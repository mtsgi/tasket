import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import ProviderSetupManual from '~/components/settings/ProviderSetupManual.vue'
import CloudBackupManager from '~/components/settings/CloudBackupManager.vue'
import {
  detectS3SubService,
  getServiceManual,
  getSharedBackupSpecGuide,
  type ManualServiceId,
} from '~/utils/cloudSetupManuals'

describe('cloudSetupManuals & ProviderSetupManual', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    const i18n = useNuxtApp().$i18n
    i18n.setLocale('ja')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  it('全6サービスが日英双方で9セクション構成と公式ドキュメントリンクを持つ', () => {
    const services: ManualServiceId[] = [
      'cloudflare-r2',
      'aws-s3',
      'minio-other',
      'webdav',
      'dropbox',
      'azure-blob',
    ]

    for (const locale of ['ja', 'en'] as const) {
      const shared = getSharedBackupSpecGuide(locale)
      expect(shared.items.length).toBeGreaterThanOrEqual(4)

      for (const id of services) {
        const manual = getServiceManual(id, locale)
        expect(manual.prerequisites.length).toBeGreaterThan(0)
        expect(manual.storageCreation.steps.length).toBeGreaterThan(0)
        expect(manual.credentials.steps.length).toBeGreaterThan(0)
        expect(manual.additionalConfig.steps.length).toBeGreaterThan(0)
        expect(manual.inputFields.length).toBeGreaterThan(0)
        expect(manual.testAndFirstBackup.steps.length).toBeGreaterThan(0)
        expect(manual.securityNotes.length).toBeGreaterThan(0)
        expect(manual.troubleshooting.length).toBeGreaterThan(0)
        expect(manual.officialDocs.length).toBeGreaterThan(0)
        for (const doc of manual.officialDocs) {
          expect(doc.url.startsWith('https://')).toBe(true)
        }
      }
    }

    // セキュリティ記述の正確性検証
    const awsJa = getServiceManual('aws-s3', 'ja')
    expect(awsJa.credentials.codeBlocks?.[0]?.code).toContain('s3:ListBucket')
    expect(awsJa.credentials.codeBlocks?.[0]?.code).toContain('s3:GetObject')
    expect(awsJa.credentials.codeBlocks?.[0]?.code).toContain('s3:PutObject')
    expect(awsJa.credentials.codeBlocks?.[0]?.code).not.toContain('s3:*')

    const dropboxEn = getServiceManual('dropbox', 'en')
    expect(dropboxEn.credentials.callouts?.[0]?.text).toContain('4 hours')
    expect(dropboxEn.credentials.steps.join(' ')).toContain('account_info.read')
    expect(dropboxEn.storageCreation.steps.join(' ')).toContain('App folder')

    const webdavEn = getServiceManual('webdav', 'en')
    expect(webdavEn.storageCreation.callouts?.[0]?.text).toContain('not supported')

    const azureEn = getServiceManual('azure-blob', 'en')
    expect(azureEn.additionalConfig.codeBlocks?.[0]?.code).toContain('x-ms-version')
    expect(azureEn.additionalConfig.codeBlocks?.[0]?.code).toContain('x-ms-blob-content-type')
  })

  it('detectS3SubService が入力エンドポイントから適切な S3 サービスを推定する', () => {
    expect(detectS3SubService('')).toBe('cloudflare-r2')
    expect(detectS3SubService('https://abc.r2.cloudflarestorage.com')).toBe('cloudflare-r2')
    expect(detectS3SubService('https://s3.ap-northeast-1.amazonaws.com')).toBe('aws-s3')
    expect(detectS3SubService('https://minio.example.com')).toBe('minio-other')
  })

  it('S3互換サービス切替・折りたたみ・コピー・外部リンク・日英即時切替が動作する', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })

    const wrapper = await mountSuspended(ProviderSetupManual, {
      props: {
        provider: 's3-compatible',
        endpoint: '',
      },
    })

    // 初期表示は Cloudflare R2（日本語）
    expect(wrapper.find('.manual-hero__title').text()).toBe('Cloudflare R2')
    expect(wrapper.findAll('[role="tab"]')).toHaveLength(3)

    // AWS S3 タブへ切替
    await wrapper.find('[data-service-tab="aws-s3"]').trigger('click')
    expect(wrapper.find('.manual-hero__title').text()).toBe('AWS S3')
    expect(wrapper.find('[data-service-tab="aws-s3"]').attributes('aria-selected')).toBe('true')

    // MinIO / その他タブへ切替
    await wrapper.find('[data-service-tab="minio-other"]').trigger('click')
    expect(wrapper.find('.manual-hero__title').text()).toContain('MinIO')

    // コピーボタン動作
    const copyBtn = wrapper.find('[data-copy-id="minio-cors-env"]')
    expect(copyBtn.exists()).toBe(true)
    await copyBtn.trigger('click')
    await nextTick()
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(writeText.mock.calls[0]?.[0]).toContain('MINIO_API_CORS_ALLOW_ORIGIN=')
    expect(copyBtn.classes()).toContain('is-copied')

    // 折りたたみセクション（セキュリティ・トラブルシューティング）の開閉
    const securityToggle = wrapper.find('[data-accordion-toggle="security"]')
    const troubleshootingToggle = wrapper.find('[data-accordion-toggle="troubleshooting"]')
    expect(securityToggle.attributes('aria-expanded')).toBe('false')
    expect(troubleshootingToggle.attributes('aria-expanded')).toBe('false')

    await securityToggle.trigger('click')
    await troubleshootingToggle.trigger('click')
    expect(securityToggle.attributes('aria-expanded')).toBe('true')
    expect(troubleshootingToggle.attributes('aria-expanded')).toBe('true')

    // 外部リンクに target="_blank" と rel="noopener noreferrer" が付与されていること
    const links = wrapper.findAll('a.doc-link')
    expect(links.length).toBeGreaterThan(0)
    for (const link of links) {
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
    }

    // 言語切替で即時更新されること
    const i18n = useNuxtApp().$i18n
    await i18n.setLocale('en')
    await nextTick()
    expect(wrapper.find('.manual-hero__title').text()).toBe('MinIO / Other S3-Compatible')
    expect(wrapper.text()).toContain('Common Backup Specifications')

    await i18n.setLocale('ja')
    await nextTick()
    expect(wrapper.find('.manual-hero__title').text()).toBe('MinIO / その他の S3 互換ストレージ')
  })

  it('設定モーダルからマニュアルを開閉しても入力途中のフォーム内容が保持される', async () => {
    const wrapper = await mountSuspended(CloudBackupManager, {
      attachTo: document.body,
    })

    // 「追加」ボタンで設定モーダルを開く
    const addBtn = wrapper.findAll('button').find(b => b.text().includes('追加'))
    expect(addBtn).toBeDefined()
    await addBtn!.trigger('click')
    await nextTick()

    // Teleport された設定モーダル内の入力欄へ入力
    const modals = document.body.querySelectorAll('.ui-modal')
    expect(modals.length).toBe(1)

    const inputs = modals[0]!.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="password"]')
    const nameInput = inputs[0]!
    const endpointInput = inputs[1]!
    const regionInput = inputs[2]!
    const bucketInput = inputs[3]!

    nameInput.value = 'My R2 Backup'
    nameInput.dispatchEvent(new Event('input'))
    endpointInput.value = 'https://test123.r2.cloudflarestorage.com'
    endpointInput.dispatchEvent(new Event('input'))
    regionInput.value = 'auto'
    regionInput.dispatchEvent(new Event('input'))
    bucketInput.value = 'tasket-prod'
    bucketInput.dispatchEvent(new Event('input'))
    await nextTick()

    // マニュアルを開く
    const manualBtn = Array.from(modals[0]!.querySelectorAll('button')).find(b => b.textContent?.includes('セットアップマニュアルを表示'))
    expect(manualBtn).toBeDefined()
    manualBtn!.click()
    await nextTick()

    const modalsWhileOpen = document.body.querySelectorAll('.ui-modal')
    expect(modalsWhileOpen.length).toBe(2)
    expect(modalsWhileOpen[1]!.textContent).toContain('Cloudflare R2')

    // マニュアルモーダルを閉じる
    const closeManualBtn = modalsWhileOpen[1]!.querySelector<HTMLButtonElement>('.ui-modal__header button')
    expect(closeManualBtn).not.toBeNull()
    closeManualBtn!.click()
    await nextTick()

    // 設定モーダルは開いたままで、入力途中の値がすべて保持されていること
    const modalsAfterClose = document.body.querySelectorAll('.ui-modal')
    expect(modalsAfterClose.length).toBe(1)
    const remainingInputs = modalsAfterClose[0]!.querySelectorAll<HTMLInputElement>('input[type="text"], input[type="password"]')
    expect(remainingInputs[0]!.value).toBe('My R2 Backup')
    expect(remainingInputs[1]!.value).toBe('https://test123.r2.cloudflarestorage.com')
    expect(remainingInputs[2]!.value).toBe('auto')
    expect(remainingInputs[3]!.value).toBe('tasket-prod')

    wrapper.unmount()
  })
})
