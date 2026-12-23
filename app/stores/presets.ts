/**
 * Piniaストア: プリセット管理
 * よく使うタスク設定をプリセットとして保存・管理します。
 * TODO プリセットは日時なし（none）・日付のみ（date）・時刻指定（datetime）の 3 状態に対応します。
 */
import { defineStore } from 'pinia'
import { v4 as uuidv4 } from 'uuid'
import type { ItemType, Preset, PresetCreateInput, PresetUpdateChanges } from '~/types/item'
import { getAllPresets, addPreset, updatePreset, deletePreset } from '~/utils/db'
import { validatePresetSchedule } from '~/utils/itemSchedule'

export const usePresetsStore = defineStore('presets', {
  /**
   * ストアの状態
   */
  state: () => ({
    presets: [] as Preset[], // すべてのプリセット
    isLoading: false, // 読み込み中フラグ
    error: null as string | null, // エラーメッセージ
  }),

  /**
   * ゲッター（算出プロパティ）
   */
  getters: {
    /**
     * 種別でフィルタリングされたプリセットを取得
     * @param type - アイテム種別
     */
    getPresetsByType: (state) => {
      return (type: ItemType) => {
        return state.presets.filter(preset => preset.type === type)
      }
    },

    /**
     * 種別でフィルタリングし、予定状態・時刻順にソートされたプリセットを取得
     * 並び順: 日時なし（作成降順）→ 日付のみ（作成降順）→ 時刻指定（日付変更線考慮の時刻昇順）
     * @param type - アイテム種別
     * @param dateChangeLine - 日付変更線の時刻（0-23時）
     */
    getPresetsByTypeSorted: (state) => {
      return (type: ItemType, dateChangeLine: number) => {
        const filtered = state.presets.filter(preset => preset.type === type)

        const modeRank = (preset: Preset) => {
          if (preset.schedule_mode === 'none') return 0
          if (preset.schedule_mode === 'date') return 1
          return 2
        }

        const getRelativeMinutes = (time: string) => {
          const [hour = 0, minute = 0] = time.split(':').map(Number)
          if (hour < dateChangeLine) {
            return (hour + 24) * 60 + minute
          }
          return hour * 60 + minute
        }

        return filtered.slice().sort((a, b) => {
          const rankDiff = modeRank(a) - modeRank(b)
          if (rankDiff !== 0) return rankDiff

          if (a.schedule_mode === 'datetime' && b.schedule_mode === 'datetime') {
            const timeDiff = getRelativeMinutes(a.time) - getRelativeMinutes(b.time)
            if (timeDiff !== 0) return timeDiff
          }

          const createdDiff = b.created_at.getTime() - a.created_at.getTime()
          if (createdDiff !== 0) return createdDiff
          return a.id.localeCompare(b.id)
        })
      }
    },
  },

  /**
   * アクション（操作メソッド）
   */
  actions: {
    /**
     * データベースからすべてのプリセットを取得
     */
    async fetchPresets() {
      this.isLoading = true
      this.error = null
      try {
        this.presets = await getAllPresets()
      }
      catch (e) {
        this.error = e instanceof Error ? e.message : 'プリセットの取得に失敗しました'
      }
      finally {
        this.isLoading = false
      }
    },

    /**
     * 新しいプリセットを作成
     * @param data - プリセットデータ（ID、作成日時は自動生成）
     */
    async createPreset(data: PresetCreateInput) {
      const mode = data.type === 'todo' ? (data.schedule_mode ?? 'datetime') : 'datetime'
      const candidate: Record<string, unknown> = {
        id: uuidv4(),
        title: data.title,
        type: data.type,
        schedule_mode: mode,
        time: mode === 'datetime' ? data.time : null,
        ...(data.type === 'expense' && data.categoryId ? { categoryId: data.categoryId } : {}),
        amount: data.type === 'todo' ? 0 : (data.amount || 0),
        notes: data.notes || '',
        created_at: new Date(),
      }
      const newPreset = validatePresetSchedule(candidate)
      await addPreset(newPreset)
      this.presets.unshift(newPreset) // 先頭に追加（新しい順）
      return newPreset
    },

    /**
     * プリセットを更新
     * @param id - プリセットID
     * @param data - 更新するデータ
     */
    async updatePresetById(id: string, data: PresetUpdateChanges) {
      if (!this.presets.some(preset => preset.id === id)) return null
      const updatedPreset = await updatePreset(id, data)
      if (!updatedPreset) return null
      const index = this.presets.findIndex(preset => preset.id === id)
      if (index !== -1) this.presets[index] = updatedPreset
      return updatedPreset
    },

    /**
     * プリセットを削除
     * @param id - 削除するプリセットのID
     */
    async deletePresetById(id: string) {
      await deletePreset(id)
      const index = this.presets.findIndex(preset => preset.id === id)
      if (index !== -1) {
        this.presets.splice(index, 1)
      }
    },
  },
})
