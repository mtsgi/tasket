/**
 * itemSchedule ユーティリティのユニットテスト
 * 3 予定状態（none / date / datetime）の検証、状態遷移、集計日判定、ソート、エクスポート表記を検証する
 */
import { describe, it, expect } from 'vitest'
import {
  ItemScheduleError,
  ItemScheduleTransitionError,
  validateItemSchedule,
  validatePresetSchedule,
  createCompletedAtConfirmation,
  createExecutedAtClearConfirmation,
  planScheduleTransition,
  applyItemEditTransition,
  assertTransitionReady,
  getItemAggregationDate,
  getEffectiveToday,
  getEffectiveTomorrow,
  isOverdueTodo,
  buildScheduledDateTimeForEffectiveDay,
  buildScheduledDateTimeExplicit,
  getItemSortTimestamp,
  compareTodosForList,
  compareItemsForSearch,
  formatItemScheduleForExport,
} from '~/utils/itemSchedule'
import {
  createDateOnlyTodo,
  createDateTimeTodo,
  createExpenseItem,
  createIncomeItem,
  createMealItem,
  createPreset,
  createUnscheduledPreset,
  createDateOnlyPreset,
  createUnscheduledTodo,
} from '../helpers/factories'

describe('itemSchedule ユーティリティ', () => {
  describe('validateItemSchedule', () => {
    it('有効な 3 状態の TODO と収支を通過させる', () => {
      expect(() => validateItemSchedule(createUnscheduledTodo())).not.toThrow()
      expect(() => validateItemSchedule(createUnscheduledTodo({
        is_completed: true,
        executed_at: new Date('2026-12-15T10:00:00'),
      }))).not.toThrow()
      expect(() => validateItemSchedule(createDateOnlyTodo({ scheduled_date: '2024-02-29' }))).not.toThrow()
      expect(() => validateItemSchedule(createDateOnlyTodo({
        scheduled_date: '2026-12-15',
        mealLog: { calories: 500 },
      }))).not.toThrow()
      expect(() => validateItemSchedule(createDateTimeTodo())).not.toThrow()
      expect(() => validateItemSchedule(createExpenseItem())).not.toThrow()
      expect(() => validateItemSchedule(createIncomeItem())).not.toThrow()
    })

    it('schedule_mode 欠落・不正値を拒否する', () => {
      const invalid = { ...createDateTimeTodo(), schedule_mode: undefined }
      expect(() => validateItemSchedule(invalid)).toThrow(ItemScheduleError)
      try {
        validateItemSchedule(invalid)
      }
      catch (err) {
        expect((err as ItemScheduleError).code).toBe('INVALID_SCHEDULE_MODE')
      }
    })

    it('支出・収入で none / date を拒否する', () => {
      expect(() => validateItemSchedule({
        ...createExpenseItem(),
        schedule_mode: 'none',
        scheduled_at: null,
        scheduled_date: null,
      })).toThrow(ItemScheduleError)

      expect(() => validateItemSchedule({
        ...createIncomeItem(),
        schedule_mode: 'date',
        scheduled_at: null,
        scheduled_date: '2026-12-15',
      })).toThrow(ItemScheduleError)
    })

    it('食事ログ付き TODO で schedule_mode === none を拒否する', () => {
      expect(() => validateItemSchedule({
        ...createUnscheduledTodo(),
        mealLog: { calories: 600 },
      })).toThrow(ItemScheduleError)
    })

    it('矛盾フィールドを黙って修復せず拒否する', () => {
      // datetime に scheduled_date が混入
      expect(() => validateItemSchedule({
        ...createDateTimeTodo(),
        scheduled_date: '2026-12-15',
      })).toThrow(ItemScheduleError)

      // date に scheduled_at が混入
      expect(() => validateItemSchedule({
        ...createDateOnlyTodo(),
        scheduled_at: new Date('2026-12-15T00:00:00'),
      })).toThrow(ItemScheduleError)

      // date に存在しない日付（2026-02-30）
      expect(() => validateItemSchedule({
        ...createDateOnlyTodo(),
        scheduled_date: '2026-02-30',
      })).toThrow(ItemScheduleError)

      // none に scheduled_date が混入
      expect(() => validateItemSchedule({
        ...createUnscheduledTodo(),
        scheduled_date: '2026-12-15',
      })).toThrow(ItemScheduleError)

      // none + 完了済みに executed_at がない
      expect(() => validateItemSchedule({
        ...createUnscheduledTodo(),
        is_completed: true,
        executed_at: null,
      })).toThrow(ItemScheduleError)

      // none + 未完了に executed_at が残っている
      expect(() => validateItemSchedule({
        ...createUnscheduledTodo(),
        is_completed: false,
        executed_at: new Date('2026-12-15T10:00:00'),
      })).toThrow(ItemScheduleError)
    })
  })

  describe('validatePresetSchedule', () => {
    it('有効な 3 状態のプリセットを通過させる', () => {
      expect(() => validatePresetSchedule(createUnscheduledPreset())).not.toThrow()
      expect(() => validatePresetSchedule(createDateOnlyPreset())).not.toThrow()
      expect(() => validatePresetSchedule(createPreset({ type: 'todo', time: '09:30' }))).not.toThrow()
      expect(() => validatePresetSchedule(createPreset({ type: 'expense', time: '12:00' }))).not.toThrow()
      expect(() => validatePresetSchedule(createPreset({ type: 'income', time: '18:00' }))).not.toThrow()
    })

    it('収支の none/date や不正時刻・矛盾 time を拒否する', () => {
      expect(() => validatePresetSchedule({ ...createPreset({ type: 'expense' }), schedule_mode: 'none', time: null })).toThrow(ItemScheduleError)
      expect(() => validatePresetSchedule({ ...createPreset({ type: 'income' }), schedule_mode: 'date', time: null })).toThrow(ItemScheduleError)
      expect(() => validatePresetSchedule({ ...createPreset({ type: 'todo' }), time: '25:00' })).toThrow(ItemScheduleError)
      expect(() => validatePresetSchedule({ ...createUnscheduledPreset(), time: '09:00' })).toThrow(ItemScheduleError)
      expect(() => validatePresetSchedule({ ...createDateOnlyPreset(), time: '09:00' })).toThrow(ItemScheduleError)
    })
  })

  describe('planScheduleTransition / applyItemEditTransition', () => {
    it('未完了 TODO の全 6 遷移でメタデータ（ID・写真・備考・重要フラグ）を保持する', () => {
      const photos = ['data:image/png;base64,AAA']
      const start = createUnscheduledTodo({
        id: 'todo-meta',
        title: 'タスク',
        notes: '大事な備考',
        is_important: true,
        photos,
      })

      // none -> date
      const toDate = assertTransitionReady(planScheduleTransition(start, { schedule_mode: 'date', scheduled_date: '2026-12-20' }))
      expect(toDate).toMatchObject({
        id: 'todo-meta',
        schedule_mode: 'date',
        scheduled_date: '2026-12-20',
        scheduled_at: null,
        notes: '大事な備考',
        is_important: true,
        photos,
      })

      // date -> datetime
      const dt = new Date(2026, 11, 20, 14, 30, 0)
      const toDateTime = assertTransitionReady(planScheduleTransition(toDate, { schedule_mode: 'datetime', scheduled_at: dt }))
      expect(toDateTime).toMatchObject({
        id: 'todo-meta',
        schedule_mode: 'datetime',
        scheduled_at: dt,
        scheduled_date: null,
        notes: '大事な備考',
        is_important: true,
        photos,
      })

      // datetime -> date
      const backToDate = assertTransitionReady(planScheduleTransition(toDateTime, { schedule_mode: 'date', scheduled_date: '2026-12-21' }))
      expect(backToDate).toMatchObject({
        id: 'todo-meta',
        schedule_mode: 'date',
        scheduled_date: '2026-12-21',
        scheduled_at: null,
      })

      // date -> none
      const backToNone = assertTransitionReady(planScheduleTransition(backToDate, { schedule_mode: 'none' }))
      expect(backToNone).toMatchObject({
        id: 'todo-meta',
        schedule_mode: 'none',
        scheduled_at: null,
        scheduled_date: null,
        notes: '大事な備考',
        is_important: true,
        photos,
      })

      // none -> datetime -> none
      const directDt = assertTransitionReady(planScheduleTransition(backToNone, { schedule_mode: 'datetime', scheduled_at: dt }))
      expect(directDt.schedule_mode).toBe('datetime')
      const backAgain = assertTransitionReady(planScheduleTransition(directDt, { schedule_mode: 'none' }))
      expect(backAgain.schedule_mode).toBe('none')
    })

    it('完了済み TODO で executed_at がある場合は予定解除時にそのまま維持する', () => {
      const executedAt = new Date('2026-12-10T15:00:00')
      const completed = createDateTimeTodo({
        id: 'done-1',
        is_completed: true,
        executed_at: executedAt,
        notes: '完了メモ',
      })

      const plan = planScheduleTransition(completed, { schedule_mode: 'none' })
      expect(plan.status).toBe('ready')
      if (plan.status === 'ready') {
        expect(plan.nextItem.schedule_mode).toBe('none')
        expect(plan.nextItem.is_completed).toBe(true)
        expect(plan.nextItem.executed_at).toEqual(executedAt)
        expect(plan.nextItem.notes).toBe('完了メモ')
      }
    })

    it('完了済み TODO で executed_at が null の場合は自動補完せず明示的な完了日時指定を要求し、確定時は確認開始時スナップショットと照合する', () => {
      const completedWithoutExec = createDateTimeTodo({
        id: 'done-no-exec',
        is_completed: true,
        executed_at: null,
        notes: 'メモ保持',
      })

      const pendingPlan = planScheduleTransition(completedWithoutExec, { schedule_mode: 'none' })
      expect(pendingPlan.status).toBe('needs_completed_at')
      expect(() => assertTransitionReady(pendingPlan)).toThrow(ItemScheduleTransitionError)

      // 確認開始後に別タブで実績日時が設定された場合は上書きせず CONCURRENT_STATE_CHANGED で拒否する
      const concurrentExec = new Date(2026, 11, 14, 15, 30, 45, 678)
      const explicitCompletedAt = new Date('2026-12-14T20:15:00')
      const confirmation = createCompletedAtConfirmation(null, true)
      const execRacePlan = planScheduleTransition(
        { ...completedWithoutExec, executed_at: concurrentExec },
        {
          schedule_mode: 'none',
          completedAt: explicitCompletedAt,
          completedAtConfirmation: confirmation,
        },
      )
      expect(execRacePlan.status).toBe('blocked')
      if (execRacePlan.status === 'blocked') {
        expect(execRacePlan.code).toBe('CONCURRENT_STATE_CHANGED')
        expect(execRacePlan.latestItem.executed_at?.getTime()).toBe(concurrentExec.getTime())
      }

      // 確認開始後に別タブで未完了へ戻された場合も上書きせず CONCURRENT_STATE_CHANGED で拒否する
      const statusRacePlan = planScheduleTransition(
        { ...completedWithoutExec, is_completed: false, executed_at: null },
        {
          schedule_mode: 'none',
          completedAt: explicitCompletedAt,
          completedAtConfirmation: confirmation,
        },
      )
      expect(statusRacePlan.status).toBe('blocked')
      if (statusRacePlan.status === 'blocked') {
        expect(statusRacePlan.code).toBe('CONCURRENT_STATE_CHANGED')
        expect(statusRacePlan.latestItem.is_completed).toBe(false)
      }

      // applyItemEditTransition でも同じスナップショット照合を行う
      const editExecRace = applyItemEditTransition(
        { ...completedWithoutExec, executed_at: concurrentExec },
        {
          schedule: { schedule_mode: 'none' },
          hasExecutedAtChange: true,
          executed_at: explicitCompletedAt,
          completedAtConfirmation: confirmation,
        },
      )
      expect(editExecRace.status).toBe('blocked')
      if (editExecRace.status === 'blocked') {
        expect(editExecRace.code).toBe('CONCURRENT_STATE_CHANGED')
        expect(editExecRace.latestItem.executed_at?.getTime()).toBe(concurrentExec.getTime())
      }

      const editStatusRace = applyItemEditTransition(
        { ...completedWithoutExec, is_completed: false, executed_at: null },
        {
          schedule: { schedule_mode: 'none' },
          hasExecutedAtChange: true,
          executed_at: explicitCompletedAt,
          completedAtConfirmation: confirmation,
        },
      )
      expect(editStatusRace.status).toBe('blocked')
      if (editStatusRace.status === 'blocked') {
        expect(editStatusRace.code).toBe('CONCURRENT_STATE_CHANGED')
      }

      // 最新レコードが確認開始時スナップショットと一致すれば確定できる
      const confirmed = assertTransitionReady(planScheduleTransition(completedWithoutExec, {
        schedule_mode: 'none',
        completedAt: explicitCompletedAt,
        completedAtConfirmation: confirmation,
      }))
      expect(confirmed).toMatchObject({
        id: 'done-no-exec',
        schedule_mode: 'none',
        is_completed: true,
        executed_at: explicitCompletedAt,
        notes: 'メモ保持',
      })
    })

    it('未完了 TODO に手動設定された executed_at がある場合は確認スナップショット一致時のみクリアし、不一致なら再確認・競合を返す', () => {
      const firstExec = new Date(2026, 11, 12, 9, 0, 12, 345)
      const secondExec = new Date(2026, 11, 12, 11, 30, 56, 789)
      const pendingWithExec = createDateOnlyTodo({
        id: 'pending-exec',
        is_completed: false,
        executed_at: firstExec,
      })

      const confirmPlan = planScheduleTransition(pendingWithExec, { schedule_mode: 'none' })
      expect(confirmPlan.status).toBe('needs_clear_executed_at_confirmation')
      expect(() => assertTransitionReady(confirmPlan)).toThrow(ItemScheduleTransitionError)

      // 古いスナップショット（secondExec と異なる firstExec）でクリアしようとすると削除せず再確認を要求
      const updatedPending = { ...pendingWithExec, executed_at: secondExec }
      const stalePlan = planScheduleTransition(updatedPending, {
        schedule_mode: 'none',
        clearExecutedAtConfirmation: createExecutedAtClearConfirmation(firstExec, false),
      })
      expect(stalePlan.status).toBe('needs_clear_executed_at_confirmation')
      if (stalePlan.status === 'needs_clear_executed_at_confirmation') {
        expect(stalePlan.existingExecutedAt.getTime()).toBe(secondExec.getTime())
      }

      // 完了状態が並行で true に変わっていた場合は CONCURRENT_STATE_CHANGED で中断
      const flippedCompleted = { ...pendingWithExec, is_completed: true }
      const flippedPlan = planScheduleTransition(flippedCompleted, {
        schedule_mode: 'none',
        clearExecutedAtConfirmation: createExecutedAtClearConfirmation(firstExec, false),
      })
      expect(flippedPlan.status).toBe('blocked')
      if (flippedPlan.status === 'blocked') {
        expect(flippedPlan.code).toBe('CONCURRENT_STATE_CHANGED')
      }

      // 最新スナップショット（secondExec・未完了）が一致すればクリア成功
      const cleared = assertTransitionReady(planScheduleTransition(updatedPending, {
        schedule_mode: 'none',
        clearExecutedAtConfirmation: createExecutedAtClearConfirmation(secondExec, false),
      }))
      expect(cleared).toMatchObject({
        id: 'pending-exec',
        schedule_mode: 'none',
        is_completed: false,
        executed_at: null,
      })
    })

    it('食事ログ付き TODO の予定解除は拒否し、日付のみへの変更は許可する', () => {
      const mealTodo = createMealItem({ scheduled_at: new Date('2026-12-15T12:00:00') })
      const blockedPlan = planScheduleTransition(mealTodo, { schedule_mode: 'none' })
      expect(blockedPlan.status).toBe('blocked')
      expect(() => assertTransitionReady(blockedPlan)).toThrow(ItemScheduleTransitionError)

      const dateOnlyMeal = assertTransitionReady(planScheduleTransition(mealTodo, { schedule_mode: 'date', scheduled_date: '2026-12-16' }))
      expect(dateOnlyMeal.schedule_mode).toBe('date')
      expect(dateOnlyMeal.scheduled_date).toBe('2026-12-16')
      expect(dateOnlyMeal.mealLog?.calories).toBe(500)
    })

    it('applyItemEditTransition は部分更新で未変更フィールドと実績日時の秒・ミリ秒を保持し、並行食事ログ追加時は日時なし変更を拒否する', () => {
      const completedNoExec = createDateOnlyTodo({ is_completed: true, executed_at: null })
      const plan = applyItemEditTransition(completedNoExec, {
        title: 'タイトル更新',
        schedule: { schedule_mode: 'none' },
        notes: '備考更新',
        is_important: true,
      })
      expect(plan.status).toBe('needs_completed_at')

      const explicitAt = new Date('2026-12-15T18:00:00')
      const ok = assertTransitionReady(applyItemEditTransition(completedNoExec, {
        title: 'タイトル更新',
        schedule: { schedule_mode: 'none' },
        hasExecutedAtChange: true,
        executed_at: explicitAt,
        notes: '備考更新',
        is_important: true,
      }))
      expect(ok).toMatchObject({
        title: 'タイトル更新',
        schedule_mode: 'none',
        is_completed: true,
        is_important: true,
        executed_at: explicitAt,
        notes: '備考更新',
      })

      // タイトルのみの部分更新で写真・食事ログ・実績日時（秒・ミリ秒含む）・予定日を保持
      const exactExec = new Date(2026, 11, 14, 15, 22, 33, 444)
      const latestWithConcurrent = createDateOnlyTodo({
        id: 'concurrent-1',
        title: '旧タイトル',
        scheduled_date: '2026-12-10',
        executed_at: exactExec,
        photos: ['data:image/png;base64,KEEP'],
        mealLog: { calories: 600, memo: '並行追加' },
        notes: '別タブ備考',
        is_important: true,
      })
      const titleOnly = assertTransitionReady(applyItemEditTransition(latestWithConcurrent, {
        title: '新タイトル',
      }))
      expect(titleOnly).toMatchObject({
        title: '新タイトル',
        scheduled_date: '2026-12-10',
        photos: ['data:image/png;base64,KEEP'],
        mealLog: { calories: 600, memo: '並行追加' },
        notes: '別タブ備考',
        is_important: true,
      })
      expect(titleOnly.executed_at?.getTime()).toBe(exactExec.getTime())

      // 並行で食事ログが付いた最新レコードに対して schedule: none を送ると拒否される
      const blockedByMeal = applyItemEditTransition(latestWithConcurrent, {
        schedule: { schedule_mode: 'none' },
      })
      expect(blockedByMeal.status).toBe('blocked')
      if (blockedByMeal.status === 'blocked') {
        expect(blockedByMeal.code).toBe('MEAL_LOG_REQUIRES_DATE')
      }
    })
  })

  describe('getItemAggregationDate（日付変更線・月末・年末の整合性）', () => {
    it('datetime は日付変更線を考慮した実効日付を返す', () => {
      // 2026-01-01 02:30 は dateChangeLine=4 で前年 2025-12-31
      const newYearLateNight = createDateTimeTodo({ scheduled_at: new Date(2026, 0, 1, 2, 30, 0) })
      expect(getItemAggregationDate(newYearLateNight, 4)).toBe('2025-12-31')
      expect(getItemAggregationDate(newYearLateNight, 0)).toBe('2026-01-01')

      // 2026-12-01 03:59 は dateChangeLine=4 で 2026-11-30
      const monthBoundary = createExpenseItem({ scheduled_at: new Date(2026, 11, 1, 3, 59, 0) })
      expect(getItemAggregationDate(monthBoundary, 4)).toBe('2026-11-30')

      // うるう年 2024-03-01 01:00 は dateChangeLine=4 で 2024-02-29
      const leapBoundary = createDateTimeTodo({ scheduled_at: new Date(2024, 2, 1, 1, 0, 0) })
      expect(getItemAggregationDate(leapBoundary, 4)).toBe('2024-02-29')
    })

    it('date は日付変更線に左右されず scheduled_date をそのまま返す', () => {
      const dateOnly = createDateOnlyTodo({ scheduled_date: '2026-12-31' })
      expect(getItemAggregationDate(dateOnly, 0)).toBe('2026-12-31')
      expect(getItemAggregationDate(dateOnly, 4)).toBe('2026-12-31')
      expect(getItemAggregationDate(dateOnly, 23)).toBe('2026-12-31')
    })

    it('none 未完了は null、none 完了済みは executed_at の実効日付を返す', () => {
      const pending = createUnscheduledTodo()
      expect(getItemAggregationDate(pending, 0)).toBeNull()
      expect(getItemAggregationDate(pending, 4)).toBeNull()

      const completedLateNight = createUnscheduledTodo({
        is_completed: true,
        executed_at: new Date(2026, 11, 16, 2, 15, 0),
      })
      expect(getItemAggregationDate(completedLateNight, 0)).toBe('2026-12-16')
      expect(getItemAggregationDate(completedLateNight, 4)).toBe('2026-12-15')
    })
  })

  describe('実効日付・期限切れ・時刻生成・ソート・エクスポート表記', () => {
    it('getEffectiveToday / getEffectiveTomorrow が日付変更線前後で正しく計算される', () => {
      const beforeBoundary = new Date(2026, 11, 16, 3, 30, 0)
      expect(getEffectiveToday(4, beforeBoundary)).toBe('2026-12-15')
      expect(getEffectiveTomorrow(4, beforeBoundary)).toBe('2026-12-16')

      const afterBoundary = new Date(2026, 11, 16, 4, 0, 0)
      expect(getEffectiveToday(4, afterBoundary)).toBe('2026-12-16')
      expect(getEffectiveTomorrow(4, afterBoundary)).toBe('2026-12-17')
    })

    it('isOverdueTodo は過去の未完了予定あり TODO のみ true にする', () => {
      expect(isOverdueTodo(createDateOnlyTodo({ scheduled_date: '2026-12-14' }), '2026-12-15', 0)).toBe(true)
      expect(isOverdueTodo(createDateOnlyTodo({ scheduled_date: '2026-12-15' }), '2026-12-15', 0)).toBe(false)
      expect(isOverdueTodo(createDateOnlyTodo({ scheduled_date: '2026-12-14', is_completed: true }), '2026-12-15', 0)).toBe(false)
      expect(isOverdueTodo(createUnscheduledTodo(), '2026-12-15', 0)).toBe(false)
      expect(isOverdueTodo(createExpenseItem({ scheduled_at: new Date(2026, 11, 10, 12, 0) }), '2026-12-15', 0)).toBe(false)
    })

    it('buildScheduledDateTimeForEffectiveDay は変更線前の深夜時刻を翌暦日に補正し、明示日時生成はそのまま保持する', () => {
      const lateNight = buildScheduledDateTimeForEffectiveDay('2026-12-15', '02:30', 4)
      expect(lateNight.getFullYear()).toBe(2026)
      expect(lateNight.getMonth()).toBe(11)
      expect(lateNight.getDate()).toBe(16)
      expect(lateNight.getHours()).toBe(2)
      expect(lateNight.getMinutes()).toBe(30)

      const explicit = buildScheduledDateTimeExplicit('2026-12-15', '02:30')
      expect(explicit.getDate()).toBe(15)
      expect(explicit.getHours()).toBe(2)
    })

    it('getItemSortTimestamp・compareTodosForList・compareSearchItems が安定ソートする', () => {
      const unscheduled = createUnscheduledTodo({ id: 'a', created_at: new Date(2026, 11, 10, 9, 0) })
      const dateOnly = createDateOnlyTodo({ id: 'b', scheduled_date: '2026-12-15', created_at: new Date(2026, 11, 10, 8, 0) })
      const timed = createDateTimeTodo({ id: 'c', scheduled_at: new Date(2026, 11, 15, 9, 0) })

      expect(Number.isFinite(getItemSortTimestamp(unscheduled))).toBe(true)
      expect(Number.isFinite(getItemSortTimestamp(dateOnly))).toBe(true)
      expect(Number.isFinite(getItemSortTimestamp(timed))).toBe(true)

      const byScheduledAsc = [unscheduled, timed, dateOnly].sort((a, b) => compareTodosForList(a, b, 'scheduled_asc', 0))
      expect(byScheduledAsc.map(i => i.id)).toEqual(['b', 'c', 'a'])

      const bySearch = [unscheduled, timed, dateOnly].sort((a, b) => compareItemsForSearch(a, b, 0))
      expect(bySearch).toHaveLength(3)
    })

    it('formatItemScheduleForExport が Invalid Date や 1970 を出力しない', () => {
      expect(formatItemScheduleForExport(createUnscheduledTodo(), 0)).toEqual({
        mode: 'none',
        date: '',
        time: '',
        executedAt: '',
      })
      expect(formatItemScheduleForExport(createDateOnlyTodo({ scheduled_date: '2026-12-15' }), 0)).toEqual({
        mode: 'date',
        date: '2026-12-15',
        time: '',
        executedAt: '',
      })
      const dtExport = formatItemScheduleForExport(createDateTimeTodo({ scheduled_at: new Date(2026, 11, 15, 9, 5) }), 0)
      expect(dtExport).toEqual({
        mode: 'datetime',
        date: '2026-12-15',
        time: '09:05',
        executedAt: '',
      })
      expect(JSON.stringify(dtExport)).not.toContain('Invalid')
      expect(JSON.stringify(dtExport)).not.toContain('1970')
    })
  })
})
