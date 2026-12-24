import { describe, it, expect } from 'vitest'
import {
  STREAK_MILESTONES,
  buildStampCalendarMonth,
  calculateStreak,
  collectRecordDates,
  DAILY_ACTIVITY_PARSE_ERROR_KEY,
  DailyActivityParseError,
  evaluateCheckInStatus,
  getMilestoneProgress,
  hasHealthRecord,
  isMilestoneDay,
  parseDailyActivities,
} from '~/utils/streak'
import jaLocale from '../../i18n/locales/ja.js'
import enLocale from '../../i18n/locales/en.js'
import { createHealthData, createItem, createRoutineLog } from '../helpers/factories'

function consecutiveDates(start: string, count: number): string[] {
  const result: string[] = []
  const [y, m, d] = start.split('-').map(Number)
  for (let i = 0; i < count; i++) {
    const dt = new Date(Date.UTC(y!, m! - 1, d! + i))
    result.push(dt.toISOString().slice(0, 10))
  }
  return result
}

describe('calculateStreak', () => {
  it('履歴なしはゼロ、直近7日は未記録', () => {
    const result = calculateStreak([], '2026-10-07')
    expect(result).toMatchObject({ current: 0, longest: 0, monthCount: 0, totalCount: 0, recordedToday: false })
    expect(result.recentDays).toHaveLength(7)
    expect(result.recentDays[0]).toEqual({ date: '2026-10-01', recorded: false })
  })
  it('並び順・重複によらず連続日数と累計日数を数える', () => {
    expect(calculateStreak(['2026-10-07', '2026-10-05', '2026-10-06', '2026-10-07'], '2026-10-07'))
      .toMatchObject({ current: 3, longest: 3, monthCount: 3, totalCount: 3, recordedToday: true })
  })
  it('今日未記録なら昨日までの連続を維持する', () => {
    expect(calculateStreak(['2026-10-05', '2026-10-06'], '2026-10-07'))
      .toMatchObject({ current: 2, longest: 2, totalCount: 2, recordedToday: false })
  })
  it('昨日も未記録なら現在はゼロ、最長と累計は残す', () => {
    expect(calculateStreak(['2026-10-03', '2026-10-04'], '2026-10-07'))
      .toMatchObject({ current: 0, longest: 2, totalCount: 2 })
  })
  it('欠けた過去日の追加で連続が復活し、削除で短くなる', () => {
    const dates = ['2026-10-03', '2026-10-04', '2026-10-06']
    expect(calculateStreak(dates, '2026-10-06').current).toBe(1)
    expect(calculateStreak([...dates, '2026-10-05'], '2026-10-06').current).toBe(4)
    expect(calculateStreak(dates, '2026-10-06').current).toBe(1)
  })
  it('月・年を跨ぎ、表示月の日数と累計を分けて数える', () => {
    const dates = ['2025-12-30', '2025-12-31', '2026-01-01']
    expect(calculateStreak(dates, '2026-01-01', '2025-12')).toMatchObject({ current: 3, monthCount: 2, totalCount: 3 })
  })
  it('うるう日を含む連続を数える', () => {
    expect(calculateStreak(['2024-02-28', '2024-02-29', '2024-03-01'], '2024-03-01').current).toBe(3)
  })
  it('未来日や無効な日付を除外する', () => {
    expect(calculateStreak(['2026-10-07', '2026-10-08', '2026-02-30', 'invalid'], '2026-10-07'))
      .toMatchObject({ current: 1, longest: 1, monthCount: 1, totalCount: 1 })
  })
})

describe('getMilestoneProgress & isMilestoneDay', () => {
  it('標準マイルストーン（7/14/30/100/180/365）および365日以降の365日単位を判定する', () => {
    for (const day of STREAK_MILESTONES) {
      expect(isMilestoneDay(day)).toBe(true)
    }
    expect(isMilestoneDay(0)).toBe(false)
    expect(isMilestoneDay(3)).toBe(false)
    expect(isMilestoneDay(366)).toBe(false)
    expect(isMilestoneDay(730)).toBe(true)
    expect(isMilestoneDay(1095)).toBe(true)
  })

  it('マイルストーン達成当日も次の目標と正確な進捗率を算出する', () => {
    expect(getMilestoneProgress(7, 7, true)).toEqual({
      reached: 7,
      nextTarget: 14,
      daysRemaining: 7,
      progressPercent: 50,
      achievedList: [7],
    })
    expect(getMilestoneProgress(30, 30, true)).toEqual({
      reached: 30,
      nextTarget: 100,
      daysRemaining: 70,
      progressPercent: 30,
      achievedList: [7, 14, 30],
    })
  })

  it('目標未達時に四捨五入で100%にならず最大99%に抑える', () => {
    expect(getMilestoneProgress(364, 364, true)).toMatchObject({
      reached: null,
      nextTarget: 365,
      daysRemaining: 1,
      progressPercent: 99,
    })
  })

  it('365日以降は365日単位で次目標を設定し、達成済みリストにも年次マイルストーンを含む', () => {
    expect(getMilestoneProgress(365, 365, true)).toEqual({
      reached: 365,
      nextTarget: 730,
      daysRemaining: 365,
      progressPercent: 50,
      achievedList: [7, 14, 30, 100, 180, 365],
    })
    expect(getMilestoneProgress(730, 730, true)).toEqual({
      reached: 730,
      nextTarget: 1095,
      daysRemaining: 365,
      progressPercent: 67,
      achievedList: [7, 14, 30, 100, 180, 365, 730],
    })
  })
})

describe('evaluateCheckInStatus', () => {
  it('初回利用は tone=first、自己ベスト更新や特別演出はオフ', () => {
    const status = evaluateCheckInStatus(['2026-10-07'], '2026-10-07')
    expect(status).toMatchObject({
      tone: 'first',
      isNewRecord: false,
      surpassedPastStreak: false,
      hasSpecialCelebration: false,
      summary: { current: 1, longest: 1, totalCount: 1, monthCount: 1 },
    })
  })

  it('初回ストリークの自己ベスト継続中（2〜6日目）は自己ベスト更新バッジのみで特別演出は行わない', () => {
    const status = evaluateCheckInStatus(consecutiveDates('2026-10-01', 4), '2026-10-04')
    expect(status).toMatchObject({
      tone: 'continuing',
      isNewRecord: true,
      surpassedPastStreak: false,
      hasSpecialCelebration: false,
    })
    expect(status.milestone).toMatchObject({ reached: null, nextTarget: 7, daysRemaining: 3 })
  })

  it('マイルストーン到達日は特別演出が有効になり、次目標の進捗も正確', () => {
    const status = evaluateCheckInStatus(consecutiveDates('2026-10-01', 7), '2026-10-07')
    expect(status).toMatchObject({
      tone: 'continuing',
      isNewRecord: true,
      hasSpecialCelebration: true,
    })
    expect(status.milestone).toMatchObject({
      reached: 7,
      nextTarget: 14,
      daysRemaining: 7,
      progressPercent: 50,
    })
  })

  it('途切れからの再開は tone=restarted で過去最長・累計を保持する', () => {
    const status = evaluateCheckInStatus(['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-10'], '2026-10-10')
    expect(status).toMatchObject({
      tone: 'restarted',
      isNewRecord: false,
      surpassedPastStreak: false,
      hasSpecialCelebration: false,
      summary: { current: 1, longest: 3, totalCount: 4 },
    })
  })

  it('過去の別連続記録に並んだ日は更新扱いにせず、ちょうど突破した日のみ特別演出を行い、翌日は通常演出に戻る', () => {
    const pastRun = ['2026-09-01', '2026-09-02', '2026-09-03'] // 3日連続
    const tied = evaluateCheckInStatus([...pastRun, '2026-10-01', '2026-10-02', '2026-10-03'], '2026-10-03')
    expect(tied).toMatchObject({ isNewRecord: false, surpassedPastStreak: false, hasSpecialCelebration: false })

    const broken = evaluateCheckInStatus([...pastRun, '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'], '2026-10-04')
    expect(broken).toMatchObject({ isNewRecord: true, surpassedPastStreak: true, hasSpecialCelebration: true })

    const nextDay = evaluateCheckInStatus([...pastRun, '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05'], '2026-10-05')
    expect(nextDay).toMatchObject({ isNewRecord: true, surpassedPastStreak: false, hasSpecialCelebration: false })
  })
})

describe('buildStampCalendarMonth', () => {
  it('利用済み・未利用・当日（済/未）・未来日・空白セルを正確に区別する', () => {
    const activityMap = new Map([
      ['2026-10-07', { date: '2026-10-07', firstOpenedAt: new Date(2026, 9, 7, 8, 15), dateChangeLine: 0 }],
    ])
    const month = buildStampCalendarMonth(
      ['2026-10-01', '2026-10-07', '2026-10-20'], // 20日は未来日のため除外される
      '2026-10',
      '2026-10-07',
      activityMap,
    )
    expect(month.daysInMonth).toBe(31)
    expect(month.recordedDays).toBe(2)
    expect(month.elapsedDays).toBe(7)
    expect(month.completionRate).toBe(Math.round((2 / 31) * 100))
    expect(month.cells.length % 7).toBe(0)

    const cell1 = month.cells.find(cell => cell.date === '2026-10-01')
    const cell2 = month.cells.find(cell => cell.date === '2026-10-02')
    const cell7 = month.cells.find(cell => cell.date === '2026-10-07')
    const cell20 = month.cells.find(cell => cell.date === '2026-10-20')

    expect(cell1?.state).toBe('stamped')
    expect(cell2?.state).toBe('missed')
    expect(cell7?.state).toBe('today-stamped')
    expect(cell7?.firstOpenedAt).toEqual(new Date(2026, 9, 7, 8, 15))
    expect(cell20?.state).toBe('future')
    expect(cell20?.isRecorded).toBe(false)
  })

  it('当日未記録は today-pending、うるう年2月は29日・未来月は記録0件になる', () => {
    const pendingToday = buildStampCalendarMonth(['2026-10-06'], '2026-10', '2026-10-07')
    expect(pendingToday.cells.find(cell => cell.date === '2026-10-07')?.state).toBe('today-pending')

    const leapFeb = buildStampCalendarMonth(['2024-02-29'], '2024-02', '2026-10-07')
    expect(leapFeb.daysInMonth).toBe(29)
    expect(leapFeb.recordedDays).toBe(1)
    expect(leapFeb.elapsedDays).toBe(29)
    expect(leapFeb.cells.find(cell => cell.date === '2024-02-29')?.state).toBe('stamped')

    const futureMonth = buildStampCalendarMonth(['2026-12-01'], '2026-12', '2026-10-07')
    expect(futureMonth.recordedDays).toBe(0)
    expect(futureMonth.elapsedDays).toBe(0)
    expect(futureMonth.completionRate).toBe(0)
    expect(futureMonth.cells.filter(cell => cell.date !== null).every(cell => cell.state === 'future')).toBe(true)

    const invalidMonth = buildStampCalendarMonth([], '2026-13', '2026-10-07')
    expect(invalidMonth.daysInMonth).toBe(0)
    expect(invalidMonth.cells).toEqual([])
  })
})

describe('collectRecordDates', () => {
  it('メタデータだけの健康レコードや空文字は記録扱いにしない', () => {
    expect(hasHealthRecord(createHealthData({ weight: undefined, bodyFatPercentage: undefined }))).toBe(false)
    expect(hasHealthRecord(createHealthData({ weight: undefined, bodyFatPercentage: undefined, healthMemo: '  ' }))).toBe(false)
  })
  it('0も有効な記録として扱い、1項目あれば達成する', () => {
    expect(hasHealthRecord(createHealthData({ weight: undefined, steps: 0 }))).toBe(true)
    expect(hasHealthRecord(createHealthData({ weight: undefined, healthMemo: '元気' }))).toBe(true)
    expect(hasHealthRecord(createHealthData({ weight: NaN, bodyFatPercentage: undefined }))).toBe(false)
  })
  it('健康と日課は保存された対象日を使う', () => {
    const result = collectRecordDates(
      [createHealthData({ date: '2026-10-07', weight: 60, sleepHours: 0, systolicBloodPressure: 120 })],
      [createRoutineLog({ date: '2026-10-06', status: 'achieved' }), createRoutineLog({ date: '2026-10-07', status: 'not_achieved' })],
      [], 4,
    )
    expect(result.health).toEqual(['2026-10-07'])
    expect(result.weight).toEqual(['2026-10-07'])
    expect(result.sleep).toEqual(['2026-10-07'])
    expect(result.bloodPressure).toEqual(['2026-10-07'])
    expect(result.routine).toEqual(['2026-10-06'])
  })
  it('TODO・収支・食事は予定日の実効日付で数え、空の食事は除く', () => {
    const result = collectRecordDates([], [], [
      createItem({ scheduled_at: new Date(2026, 9, 7, 2), mealLog: { calories: 0 } }),
      createItem({ type: 'expense', scheduled_at: new Date(2026, 9, 7, 4), mealLog: {} }),
      createItem({ type: 'income', scheduled_at: new Date(2026, 9, 7, 5) }),
    ], 4)
    expect(result.todo).toEqual(['2026-10-06'])
    expect(result.expense).toEqual(['2026-10-07', '2026-10-07'])
    expect(result.meal).toEqual(['2026-10-06'])
    expect(calculateStreak(result.overall, '2026-10-07').current).toBe(2)
  })
  it('未来の健康記録は存在しても現在の達成には使わない', () => {
    const result = collectRecordDates([createHealthData({ date: '2026-10-08', weight: 60 })], [], [], 4)
    expect(calculateStreak(result.health, '2026-10-07').current).toBe(0)
  })
  it('複数睡眠セッション（sleepSessions）から算出した睡眠時間やHealth Connect取得データがストリーク集計に反映される', () => {
    const recordWithSleepSessionsOnly = createHealthData({
      date: '2026-10-06',
      weight: undefined,
      bodyFatPercentage: undefined,
      sleepHours: undefined,
      sleepSessions: [
        { startTime: '23:30', endTime: '06:30' },
        { startTime: '13:00', endTime: '14:00' },
      ],
    })
    const recordFromHealthConnect = createHealthData({
      date: '2026-10-07',
      weight: 65.2,
      bodyFatPercentage: 18.5,
      steps: 9500,
      sleepHours: 7.5,
      sleepSessions: [
        { startTime: '2026-10-06T14:30:00.000Z', endTime: '2026-10-06T22:00:00.000Z' },
      ],
      healthConnectSync: {
        weight: 65.2,
        bodyFatPercentage: 18.5,
        steps: 9500,
        sleepHours: 7.5,
      },
    })

    expect(hasHealthRecord(recordWithSleepSessionsOnly)).toBe(true)
    const dates = collectRecordDates([recordWithSleepSessionsOnly, recordFromHealthConnect], [], [], 0)
    expect(dates.health).toEqual(['2026-10-06', '2026-10-07'])
    expect(dates.sleep).toEqual(['2026-10-06', '2026-10-07'])
    expect(dates.weight).toEqual(['2026-10-07'])
    expect(dates.steps).toEqual(['2026-10-07'])
    expect(calculateStreak(dates.sleep, '2026-10-07')).toMatchObject({
      current: 2,
      longest: 2,
      recordedToday: true,
    })
  })

  it('3状態TODO（日時なし未完了は除外・日時なし完了は完了日・日付のみは予定日・未来日は除外）で連続記録を集計する', () => {
    const dates = collectRecordDates([], [], [
      createItem({ schedule_mode: 'none', is_completed: false }), // 未完了日時なし -> 除外
      createItem({ schedule_mode: 'none', is_completed: true, executed_at: new Date(2026, 9, 6, 2, 30) }), // 変更線4で 10/5
      createItem({ schedule_mode: 'date', scheduled_date: '2026-10-06', mealLog: { calories: 500 } }), // 日付のみ + 食事ログ
      createItem({ schedule_mode: 'date', scheduled_date: '2026-10-08' }), // 未来日 -> calculateStreakで除外
    ], 4)

    expect(dates.todo).toEqual(['2026-10-05', '2026-10-06', '2026-10-08'])
    expect(dates.meal).toEqual(['2026-10-06'])
    expect(calculateStreak(dates.todo, '2026-10-07')).toMatchObject({
      current: 2,
      longest: 2,
      totalCount: 2,
      recordedToday: false,
    })
  })
})

describe('parseDailyActivities', () => {
  it('旧形式のバックアップに履歴がなくても読み込める', () => {
    expect(parseDailyActivities(undefined)).toEqual([])
  })
  it('日時をDateに復元する', () => {
    expect(parseDailyActivities([{ date: '2026-10-06', firstOpenedAt: '2026-10-06T12:00:00Z', dateChangeLine: 4 }])[0])
      .toEqual({ date: '2026-10-06', firstOpenedAt: new Date('2026-10-06T12:00:00Z'), dateChangeLine: 4 })
  })
  it.each([
    null, {}, [null],
    [{ date: '2026-02-30', firstOpenedAt: '2026-10-06T12:00:00Z', dateChangeLine: 4 }],
    [{ date: '2026-10-06', firstOpenedAt: 'invalid', dateChangeLine: 4 }],
    [{ date: '2026-10-06', firstOpenedAt: '2026-10-06T12:00:00Z', dateChangeLine: 24 }],
  ])('無効な履歴は i18n 対応の DailyActivityParseError を投げる: %j', (data) => {
    try {
      parseDailyActivities(data)
      expect.unreachable('DailyActivityParseError が投げられるべき')
    }
    catch (error) {
      expect(error).toBeInstanceOf(DailyActivityParseError)
      expect((error as DailyActivityParseError).i18nKey).toBe(DAILY_ACTIVITY_PARSE_ERROR_KEY)
    }
  })

  it('デイリーチェックイン・スタンプ帳およびエラー案内の i18n キーが日英ロケールに存在する', () => {
    const keys = [
      DAILY_ACTIVITY_PARSE_ERROR_KEY,
      'データベースの更新が待機中です',
      '他のタブで開いているTasketを閉じてください。閉じると自動的に再開します。',
      '過去最長を更新！',
      'おかえりなさい！',
      '自己ベスト更新',
      '現在の連続',
      '過去最長',
      '今月の利用',
      '累計利用',
      '次の目標: {target}日連続',
      'あと{days}日',
      'スタンプ帳を見る',
      '月間スタンプ帳',
      'この月の履歴はまだありません',
      '初回チェックイン {time}',
      'この日を見る',
      'デイリーチェックイン',
      'デイリーチェックインモーダルを自動表示',
    ] as const
    for (const key of keys) {
      expect(jaLocale[key]).toBeTruthy()
      expect(enLocale[key]).toBeTruthy()
    }
    for (const day of ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const) {
      expect(jaLocale[`weekday.${day}`]).toBeTruthy()
      expect(enLocale[`weekday.${day}`]).toBeTruthy()
    }
  })
})
