/**
 * Piniaストア: クラウドバックアップ管理
 * クラウドストレージへのバックアップ・復元を管理します。
 */
import { defineStore } from 'pinia'
import { v4 as uuidv4 } from 'uuid'
import type { CloudBackupConfig, BackupHistory, CloudProvider } from '~/types/cloudBackup'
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
import { applyBackupData, createBackupData, prepareBackupData } from '~/utils/backupData'
import { useStreakStore } from '~/stores/streak'
import { S3CompatibleAdapter } from '~/utils/cloudAdapters/S3CompatibleAdapter'
import { WebDAVAdapter } from '~/utils/cloudAdapters/WebDAVAdapter'
import { DropboxAdapter } from '~/utils/cloudAdapters/DropboxAdapter'
import { AzureBlobAdapter } from '~/utils/cloudAdapters/AzureBlobAdapter'
import type { BaseCloudAdapter } from '~/utils/cloudAdapters/BaseCloudAdapter'

export const useCloudBackupStore = defineStore('cloudBackup', {
  /**
   * ストアの状態
   */
  state: () => ({
    configs: [] as CloudBackupConfig[],
    histories: [] as BackupHistory[],
    isLoading: false,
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
  },

  /**
   * アクション
   */
  actions: {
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
     * データをバックアップ
     */
    async backup(configId: string, type: 'manual' | 'auto' = 'manual'): Promise<BackupHistory> {
      try {
        this.isLoading = true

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
          const backupData = await createBackupData()

          // クラウドにアップロード
          const adapter = this.getAdapter(config)
          const filename = `tasket-backup-${new Date().toISOString().split('T')[0]}-${Date.now()}.json`
          const remotePath = await adapter.upload(backupData, filename)

          // バックアップサイズを計算
          const size = new Blob([JSON.stringify(backupData)]).size

          // 履歴を更新
          history.status = 'success'
          history.size = size
          history.itemCount = backupData.items.length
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
          // エラー時は履歴を更新
          history.status = 'failed'
          history.error = error instanceof Error ? error.message : 'バックアップに失敗しました'
          await updateBackupHistory(history)
          await this.fetchHistories()
          throw error
        }
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'バックアップに失敗しました'
        console.error('バックアップに失敗しました:', e)
        throw e
      }
      finally {
        this.isLoading = false
      }
    },

    /**
     * データを復元
     */
    async restore(configId: string, remotePath: string): Promise<void> {
      try {
        this.isLoading = true

        const config = await getCloudBackupConfigById(configId)
        if (!config) {
          throw new Error('設定が見つかりません')
        }

        // クラウドからダウンロード
        const adapter = this.getAdapter(config)
        const data = prepareBackupData(await adapter.download(remotePath))

        // 復元中は自動チェックインを抑止し、コミット後に最新の状態を読み込む。
        const streakStore = useStreakStore()
        await streakStore.runWithAutoCheckInSuspended(async () => {
          await applyBackupData(data, 'replace')
          streakStore.showDailyModal = false
          if (data.settings.length || data.categories) {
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
        console.error('データの復元に失敗しました:', e)
        throw e
      }
      finally {
        this.isLoading = false
      }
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
