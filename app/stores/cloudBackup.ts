/**
 * Piniaストア: クラウドバックアップ管理
 * クラウドストレージへのデータバックアップ・復元を管理します。
 */
import { defineStore } from 'pinia'
import { v4 as uuidv4 } from 'uuid'
import type { CloudBackupCompression, CloudBackupConfig, BackupHistory, CloudProvider } from '~/types/cloudBackup'
import {
  getAllCloudBackupConfigs,
  getCloudBackupConfigById,
  saveCloudBackupConfig,
  deleteCloudBackupConfig,
  getAllBackupHistory,
  addBackupHistory,
  updateBackupHistory,
} from '~/utils/db'
import { encrypt } from '~/utils/encryption'
import {
  applyBackupData,
  createBackupSnapshotBlobParts,
  prepareBackupData,
  releasePreparedBackupReferences,
} from '~/utils/backupData'
import {
  BackupCodecError,
  decodeBackupStream,
  encodeBackupPartsToBlob,
  isBackupAbortError,
  throwIfAborted,
  yieldToEventLoop,
  type BackupFormat,
  type BackupProgress,
} from '~/utils/backupCodec'
import { runWithBackupLock } from '~/utils/backupLock'
import { useStreakStore } from '~/stores/streak'
import { S3CompatibleAdapter } from '~/utils/cloudAdapters/S3CompatibleAdapter'
import { WebDAVAdapter } from '~/utils/cloudAdapters/WebDAVAdapter'
import { DropboxAdapter } from '~/utils/cloudAdapters/DropboxAdapter'
import { AzureBlobAdapter } from '~/utils/cloudAdapters/AzureBlobAdapter'
import { isCloudTimeoutError } from '~/utils/cloudAdapters/httpRetry'
import { ItemScheduleError } from '~/utils/itemSchedule'
import type { BaseCloudAdapter } from '~/utils/cloudAdapters/BaseCloudAdapter'

interface CloudBackupRuntime {
  abortController: AbortController | null
}

const runtimeMap = new WeakMap<object, CloudBackupRuntime>()

function getRuntime(store: object): CloudBackupRuntime {
  let runtime = runtimeMap.get(store)
  if (!runtime) {
    runtime = { abortController: null }
    runtimeMap.set(store, runtime)
  }
  return runtime
}

function attachBeforeUnloadGuard(): () => void {
  if (typeof window === 'undefined') return () => {}
  const handler = (event: BeforeUnloadEvent) => {
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', handler)
  return () => {
    window.removeEventListener('beforeunload', handler)
  }
}

export const useCloudBackupStore = defineStore('cloudBackup', {
  /**
   * ストアの状態
   */
  state: () => ({
    configs: [] as CloudBackupConfig[],
    histories: [] as BackupHistory[],
    isLoading: false,
    activeOperation: null as 'backup' | 'restore' | null,
    activeConfigId: null as string | null,
    operationProgress: null as BackupProgress | null,
    canCancel: false,
    error: null as string | null,
  }),

  /**
   * ゲッター
   */
  getters: {
    /**
     * 有効な設定を取得
     */
    enabledConfigs(): CloudBackupConfig[] {
      return this.configs.filter(config => config.isEnabled)
    },

    /**
     * デフォルトの設定を取得（最初の有効な設定）
     */
    defaultConfig(): CloudBackupConfig | undefined {
      return this.enabledConfigs[0]
    },

    /**
     * クラウドバックアップまたは復元が進行中かどうか
     */
    isOperating(): boolean {
      return this.activeOperation !== null
    },
  },

  /**
   * アクション
   */
  actions: {
    /**
     * 実行中のクラウドバックアップ／復元をキャンセル（DB反映中は無効）
     */
    cancelCurrentOperation(): boolean {
      if (!this.canCancel) return false
      const runtime = getRuntime(this)
      if (!runtime.abortController) return false
      runtime.abortController.abort()
      return true
    },

    /**
     * すべての設定を読み込み
     */
    async fetchConfigs() {
      try {
        this.isLoading = true
        this.configs = await getAllCloudBackupConfigs()
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'クラウドバックアップ設定の読み込みに失敗しました'
        console.error('クラウドバックアップ設定の読み込みに失敗しました:', e)
      }
      finally {
        this.isLoading = false
      }
    },

    /**
     * すべてのバックアップ履歴を読み込み
     */
    async fetchHistories() {
      try {
        this.isLoading = true
        this.histories = await getAllBackupHistory()
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'バックアップ履歴の読み込みに失敗しました'
        console.error('バックアップ履歴の読み込みに失敗しました:', e)
      }
      finally {
        this.isLoading = false
      }
    },

    /**
     * 設定を作成
     */
    async createConfig(params: {
      provider: CloudProvider
      name: string
      endpoint?: string
      region?: string
      bucket?: string
      accessKeyId?: string
      secretAccessKey?: string
      isEnabled?: boolean
      autoBackup?: boolean
      autoBackupInterval?: number
      compression?: CloudBackupCompression
    }): Promise<CloudBackupConfig> {
      try {
        this.isLoading = true

        // 認証情報を暗号化
        const accessKeyId = params.accessKeyId ? await encrypt(params.accessKeyId) : undefined
        const secretAccessKey = params.secretAccessKey ? await encrypt(params.secretAccessKey) : undefined

        const config: CloudBackupConfig = {
          id: uuidv4(),
          provider: params.provider,
          name: params.name,
          endpoint: params.endpoint,
          region: params.region,
          bucket: params.bucket,
          accessKeyId,
          secretAccessKey,
          isEnabled: params.isEnabled ?? true,
          autoBackup: params.autoBackup ?? false,
          autoBackupInterval: params.autoBackupInterval,
          compression: params.compression ?? 'gzip',
          created_at: new Date(),
          updated_at: new Date(),
        }

        await saveCloudBackupConfig(config)
        await this.fetchConfigs()

        return config
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'クラウドバックアップ設定の作成に失敗しました'
        console.error('クラウドバックアップ設定の作成に失敗しました:', e)
        throw e
      }
      finally {
        this.isLoading = false
      }
    },

    /**
     * 設定を更新
     */
    async updateConfig(
      id: string,
      params: Partial<{
        name: string
        endpoint: string
        region: string
        bucket: string
        accessKeyId: string
        secretAccessKey: string
        isEnabled: boolean
        autoBackup: boolean
        autoBackupInterval: number
        compression: CloudBackupCompression
        last_backup_at: Date
      }>,
    ): Promise<void> {
      try {
        this.isLoading = true

        const existingConfig = await getCloudBackupConfigById(id)
        if (!existingConfig) {
          throw new Error('設定が見つかりません')
        }

        // 認証情報が更新される場合は暗号化
        const accessKeyId = params.accessKeyId
          ? await encrypt(params.accessKeyId)
          : existingConfig.accessKeyId
        const secretAccessKey = params.secretAccessKey
          ? await encrypt(params.secretAccessKey)
          : existingConfig.secretAccessKey

        const updatedConfig: CloudBackupConfig = {
          ...existingConfig,
          name: params.name ?? existingConfig.name,
          endpoint: params.endpoint ?? existingConfig.endpoint,
          region: params.region ?? existingConfig.region,
          bucket: params.bucket ?? existingConfig.bucket,
          accessKeyId,
          secretAccessKey,
          isEnabled: params.isEnabled ?? existingConfig.isEnabled,
          autoBackup: params.autoBackup ?? existingConfig.autoBackup,
          autoBackupInterval: params.autoBackupInterval ?? existingConfig.autoBackupInterval,
          compression: params.compression ?? existingConfig.compression,
          last_backup_at: params.last_backup_at ?? existingConfig.last_backup_at,
          updated_at: new Date(),
        }

        await saveCloudBackupConfig(updatedConfig)
        await this.fetchConfigs()
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'クラウドバックアップ設定の更新に失敗しました'
        console.error('クラウドバックアップ設定の更新に失敗しました:', e)
        throw e
      }
      finally {
        this.isLoading = false
      }
    },

    /**
     * 設定を削除
     */
    async deleteConfig(id: string): Promise<void> {
      try {
        this.isLoading = true
        await deleteCloudBackupConfig(id)
        await this.fetchConfigs()
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'クラウドバックアップ設定の削除に失敗しました'
        console.error('クラウドバックアップ設定の削除に失敗しました:', e)
        throw e
      }
      finally {
        this.isLoading = false
      }
    },

    /**
     * クラウドアダプターを取得
     */
    getAdapter(config: CloudBackupConfig): BaseCloudAdapter {
      switch (config.provider) {
        case 's3-compatible':
          return new S3CompatibleAdapter(config)
        case 'webdav':
          return new WebDAVAdapter(config)
        case 'dropbox':
          return new DropboxAdapter(config)
        case 'azure-blob':
          return new AzureBlobAdapter(config)
        default:
          throw new Error(`サポートされていないプロバイダー: ${config.provider}`)
      }
    },

    /**
     * 接続テスト
     */
    async testConnection(configId: string): Promise<boolean> {
      try {
        const config = await getCloudBackupConfigById(configId)
        if (!config) {
          throw new Error('設定が見つかりません')
        }

        const adapter = this.getAdapter(config)
        return await adapter.testConnection()
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : '接続テストに失敗しました'
        console.error('接続テストに失敗しました:', e)
        return false
      }
    },

    /**
     * データをバックアップ（手動・自動バックアップの共通パイプライン）
     */
    async backup(configId: string, type: 'manual' | 'auto' = 'manual'): Promise<BackupHistory> {
      return await runWithBackupLock(`cloud-backup:${type}`, async () => {
        const runtime = getRuntime(this)
        const controller = new AbortController()
        runtime.abortController = controller

        try {
          this.isLoading = true
          this.activeOperation = 'backup'
          this.activeConfigId = configId
          this.canCancel = true
          this.operationProgress = { stage: 'reading', indeterminate: true }
          this.error = null

          const config = await getCloudBackupConfigById(configId)
          if (!config) {
            throw new Error('設定が見つかりません')
          }

          // バックアップ履歴を作成
          const history: BackupHistory = {
            id: uuidv4(),
            configId,
            status: 'in-progress',
            type,
            created_at: new Date(),
          }
          await addBackupHistory(history)
          await this.fetchHistories()

          try {
            // 1. 単一 readonly トランザクションで全9ストアのスナップショットを取得（512 MiB 上限検査含む）
            const snapshot = await createBackupSnapshotBlobParts({
              signal: controller.signal,
              onProgress: (progress) => {
                this.operationProgress = progress
              },
            })

            // 2. 設定に応じて gzip 圧縮または非圧縮 JSON へエンコード（2回目の JSON.stringify は行わない）
            const preferredFormat: BackupFormat = config.compression === 'none' ? 'json' : 'gzip'
            const encoded = await encodeBackupPartsToBlob(
              snapshot.blobParts,
              { uncompressedBytes: snapshot.uncompressedBytes, itemCount: snapshot.itemCount },
              {
                format: preferredFormat,
                signal: controller.signal,
                onProgress: (progress) => {
                  this.operationProgress = progress
                },
              },
            )

            // 3. クラウドへバイナリアップロード（単一 PUT は不定進捗、分割送信時は確定進捗へ切替）
            this.operationProgress = {
              stage: 'uploading',
              indeterminate: true,
              totalBytes: encoded.byteSize,
            }

            const adapter = this.getAdapter(config)
            const filename = `tasket-backup-${new Date().toISOString().split('T')[0]}-${Date.now()}${encoded.extension}`
            const remotePath = await adapter.upload(
              {
                blob: encoded.blob,
                filename,
                contentType: encoded.contentType,
                size: encoded.byteSize,
              },
              {
                signal: controller.signal,
                onProgress: (loaded, total) => {
                  this.operationProgress = total && total > 0
                    ? {
                        stage: 'uploading',
                        indeterminate: false,
                        percent: Math.min(100, Math.round((loaded / total) * 100)),
                        bytesProcessed: loaded,
                        totalBytes: total,
                      }
                    : {
                        stage: 'uploading',
                        indeterminate: true,
                        bytesProcessed: loaded,
                      }
                },
              },
            )

            // 履歴を実保存・転送バイト数および圧縮前サイズ・形式で更新
            history.status = 'success'
            history.size = encoded.byteSize
            history.uncompressedSize = encoded.uncompressedByteSize
            history.format = encoded.format
            history.itemCount = encoded.itemCount
            history.remotePath = remotePath
            await updateBackupHistory(history)

            // 設定の最終バックアップ日時を更新
            await this.updateConfig(configId, {
              last_backup_at: new Date(),
            })

            await this.fetchHistories()
            return history
          }
          catch (error) {
            // エラー・キャンセル時は必ず履歴を failed に更新し in-progress 放置を防ぐ
            history.status = 'failed'
            history.error = isBackupAbortError(error)
              ? '処理がキャンセルされました'
              : isCloudTimeoutError(error)
                ? error.i18nKey
                : error instanceof BackupCodecError || error instanceof ItemScheduleError
                  ? error.i18nKey
                  : error instanceof Error ? error.message : 'バックアップに失敗しました'
            await updateBackupHistory(history)
            await this.fetchHistories()
            throw error
          }
        }
        catch (e) {
          this.error = e instanceof Error ? e.message : 'バックアップに失敗しました'
          if (!isBackupAbortError(e)) {
            console.error('バックアップに失敗しました:', e)
          }
          throw e
        }
        finally {
          runtime.abortController = null
          this.isLoading = false
          this.activeOperation = null
          this.activeConfigId = null
          this.operationProgress = null
          this.canCancel = false
        }
      })
    },

    /**
     * データを復元（旧 .json および新 .json.gz の双方をマジックバイト自動判別で復元）
     */
    async restore(configId: string, remotePath: string): Promise<void> {
      return await runWithBackupLock('cloud-restore', async () => {
        const runtime = getRuntime(this)
        const controller = new AbortController()
        runtime.abortController = controller
        let removeBeforeUnload = () => {}

        try {
          this.isLoading = true
          this.activeOperation = 'restore'
          this.activeConfigId = configId
          this.canCancel = true
          this.operationProgress = { stage: 'downloading', indeterminate: true }
          this.error = null

          const config = await getCloudBackupConfigById(configId)
          if (!config) {
            throw new Error('設定が見つかりません')
          }

          // 1. クラウドからストリームダウンロード
          const adapter = this.getAdapter(config)
          const downloadResult = await adapter.download(remotePath, {
            signal: controller.signal,
          })

          // 2. ストリームサイズ上限監視・マジックバイト判別・解凍・厳格UTF-8デコード・JSONパース
          const decoded = await decodeBackupStream(downloadResult.stream, {
            contentLength: downloadResult.contentLength,
            reportDownloadStage: true,
            signal: controller.signal,
            onProgress: (progress) => {
              this.operationProgress = progress
            },
          })

          // 3. スキーマ・カテゴリ参照の全件検証（ここまで既存DBは一切書き換えず、キャンセル可能）
          this.operationProgress = { stage: 'validating', indeterminate: true }
          throwIfAborted(controller.signal)

          const data = prepareBackupData(decoded.data)
          decoded.data = null

          // 同期の JSON.parse / prepareBackupData 中に発生した UI キャンセル操作を
          // 処理できるようイベントループへ制御を戻してから、不可逆な DB 反映へ移行する
          await yieldToEventLoop()
          if (controller.signal.aborted) {
            releasePreparedBackupReferences(data)
            throwIfAborted(controller.signal)
          }

          // 4. DB反映開始（トランザクションの整合性保護のためキャンセルを無効化＋離脱警告）
          this.canCancel = false
          this.operationProgress = { stage: 'applying', indeterminate: true }
          removeBeforeUnload = attachBeforeUnloadGuard()

          const shouldReloadSettings = data.settings.length > 0 || Boolean(data.categories)

          // 復元中は自動チェックインを抑止し、コミット後に最新の状態を読み込む。
          const streakStore = useStreakStore()
          await streakStore.runWithAutoCheckInSuspended(async () => {
            await applyBackupData(data, 'replace', [], { signal: controller.signal })
            // DB書き込み完了後に検証済みオブジェクト参照を解放してから Pinia 再読込を行う
            releasePreparedBackupReferences(data)

            streakStore.closeDailyModal()
            // バックアップ復元時は同一端末であっても生体認証を常に無効化する
            await useLockStore().syncBiometricDisabledAfterRestore()
            if (shouldReloadSettings) {
              await useSettingsStore().loadSettings()
              await useLockStore().loadSettings()
              await useTutorialStore().loadTutorialState()
            }
            useDayTitlesStore().$reset()
            await Promise.all([
              useExpenseCategoriesStore().fetchCategories(),
              usePresetsStore().fetchPresets(),
              useHealthDataStore().fetchHealthData({ force: true }),
              useItemsStore().fetchItems({ force: true }),
              useRoutinesStore().fetchAllRoutines(),
              useRoutinesStore().fetchAllRoutineLogs(),
            ])
          })
        }
        catch (e) {
          this.error = e instanceof Error ? e.message : 'データの復元に失敗しました'
          if (!isBackupAbortError(e)) {
            console.error('データの復元に失敗しました:', e)
          }
          throw e
        }
        finally {
          removeBeforeUnload()
          runtime.abortController = null
          this.isLoading = false
          this.activeOperation = null
          this.activeConfigId = null
          this.operationProgress = null
          this.canCancel = false
        }
      })
    },

    /**
     * バックアップファイルのリストを取得
     */
    async listBackupFiles(configId: string): Promise<Array<{ path: string, size: number, lastModified: Date }>> {
      try {
        const config = await getCloudBackupConfigById(configId)
        if (!config) {
          throw new Error('設定が見つかりません')
        }

        const adapter = this.getAdapter(config)
        return await adapter.list()
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'バックアップファイルのリスト取得に失敗しました'
        console.error('バックアップファイルのリスト取得に失敗しました:', e)
        throw e
      }
    },
  },
})
