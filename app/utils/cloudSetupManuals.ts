/**
 * クラウドバックアップ セットアップマニュアルの構造化データ（日本語 / 英語）
 *
 * - v-html を使わずにセマンティックな Vue テンプレートで描画するための型付き定義
 * - 実際のクラウドアダプター実装（S3CompatibleAdapter / WebDAVAdapter / DropboxAdapter / AzureBlobAdapter）
 *   および各公式ドキュメントに準拠した最小権限・CORS・大容量バックアップ仕様を記載
 */
import type { CloudProvider } from '~/types/cloudBackup'

export type ManualLocale = 'ja' | 'en'

export type S3SubServiceId = 'cloudflare-r2' | 'aws-s3' | 'minio-other'

export type ManualServiceId = S3SubServiceId | 'webdav' | 'dropbox' | 'azure-blob'

export interface ManualCodeBlock {
  id: string
  label: string
  language?: string
  code: string
  copyable?: boolean
}

export interface ManualCallout {
  tone: 'info' | 'warning'
  title?: string
  text: string
}

export interface ManualStepSection {
  intro?: string
  steps: string[]
  codeBlocks?: ManualCodeBlock[]
  callouts?: ManualCallout[]
}

export interface ManualFieldRow {
  field: string
  example: string
  required: boolean
  description: string
  copyable?: boolean
}

export interface ManualTroubleshootingItem {
  symptom: string
  cause: string
  solution: string
}

export interface ManualExternalLink {
  label: string
  url: string
}

export interface ServiceManual {
  id: ManualServiceId
  title: string
  subtitle: string
  supportsCorsOriginHelper: boolean
  prerequisites: string[]
  storageCreation: ManualStepSection
  credentials: ManualStepSection
  additionalConfig: ManualStepSection
  inputFields: ManualFieldRow[]
  testAndFirstBackup: ManualStepSection
  securityNotes: string[]
  troubleshooting: ManualTroubleshootingItem[]
  officialDocs: ManualExternalLink[]
}

export interface SharedBackupSpecItem {
  label: string
  text: string
}

export interface SharedBackupSpecGuide {
  title: string
  items: SharedBackupSpecItem[]
}

export const S3_SUB_SERVICES: ReadonlyArray<{
  id: S3SubServiceId
  label: Record<ManualLocale, string>
}> = [
  { id: 'cloudflare-r2', label: { ja: 'Cloudflare R2', en: 'Cloudflare R2' } },
  { id: 'aws-s3', label: { ja: 'AWS S3', en: 'AWS S3' } },
  { id: 'minio-other', label: { ja: 'MinIO / その他', en: 'MinIO / Other' } },
]

export const ORIGIN_PLACEHOLDER = '{{ORIGIN}}'
export const DEFAULT_ORIGIN_EXAMPLE = 'https://your-tasket-domain.example'

/**
 * 入力中の S3 エンドポイントから最適な S3 サブサービスを推定する
 */
export function detectS3SubService(endpoint?: string): S3SubServiceId {
  const normalized = (endpoint ?? '').trim().toLowerCase()
  if (!normalized) return 'cloudflare-r2'
  if (normalized.includes('r2.cloudflarestorage.com')) return 'cloudflare-r2'
  if (normalized.includes('amazonaws.com')) return 'aws-s3'
  return 'minio-other'
}

/**
 * プロバイダー種別から表示対象のマニュアルサービスIDを決定する
 */
export function resolveManualServiceId(
  provider: CloudProvider,
  s3SubService: S3SubServiceId = 'cloudflare-r2',
): ManualServiceId | null {
  switch (provider) {
    case 's3-compatible':
      return s3SubService
    case 'webdav':
      return 'webdav'
    case 'dropbox':
      return 'dropbox'
    case 'azure-blob':
      return 'azure-blob'
    default:
      return null
  }
}

/**
 * コードブロックやURL内の {{ORIGIN}} プレースホルダーを現在のオリジンへ置換する
 */
export function resolveOriginPlaceholder(text: string, origin: string): string {
  return text.split(ORIGIN_PLACEHOLDER).join(origin || DEFAULT_ORIGIN_EXAMPLE)
}

export const SHARED_BACKUP_SPEC_GUIDE: Record<ManualLocale, SharedBackupSpecGuide> = {
  ja: {
    title: 'バックアップ共通仕様',
    items: [
      {
        label: '既定の保存形式',
        text: '可逆の gzip 圧縮 JSON（.json.gz）が既定です。写真を劣化させず保存容量と通信量を削減できます。',
      },
      {
        label: '形式の切り替えと旧形式互換',
        text: '設定画面の「バックアップ形式」から非圧縮 JSON（.json）へ切り替え可能です。過去の非圧縮 .json バックアップも実データから自動判別して復元できます。',
      },
      {
        label: 'Tasket のサイズ上限とクラウド側の上限',
        text: 'Tasket 自身の安全上限は展開前・解凍後とも 512 MiB です（モバイルブラウザではメモリ制約により 512 MiB 未満でも復元時に制限へ達する場合があります）。各クラウドやリバースプロキシの単一リクエスト上限はこれとは別です。',
      },
      {
        label: '認証情報の取り扱い',
        text: '入力したキー・トークンは端末内（IndexedDB）で暗号化保存されますが、いかなる認証情報も第三者へ共有・公開しないでください。',
      },
    ],
  },
  en: {
    title: 'Common Backup Specifications',
    items: [
      {
        label: 'Default format',
        text: 'Lossless gzip-compressed JSON (.json.gz) is enabled by default to reduce storage and transfer size without re-encoding photos.',
      },
      {
        label: 'Format switching & legacy compatibility',
        text: 'You can switch to uncompressed JSON (.json) in "Backup Format". Legacy uncompressed .json backups remain automatically detectable and restorable.',
      },
      {
        label: 'Tasket limit vs. cloud provider limits',
        text: 'Tasket enforces a 512 MiB safety limit for both compressed and uncompressed data (mobile browsers may hit tab RAM limits below 512 MiB during restore). Provider or proxy upload limits are separate from Tasket’s limit.',
      },
      {
        label: 'Credential protection',
        text: 'Credentials are encrypted locally in IndexedDB, but never share or publish access keys, SAS tokens, app passwords, or Dropbox tokens with third parties.',
      },
    ],
  },
}

const JA_MANUALS: Record<ManualServiceId, ServiceManual> = {
  'cloudflare-r2': {
    id: 'cloudflare-r2',
    title: 'Cloudflare R2',
    subtitle: 'S3 互換 API を利用（無料枠あり・転送料金無料・PWA での大容量バックアップに推奨）',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'Cloudflare アカウント（R2 を有効化済みであること）',
      'Tasket を開いている実際のオリジン URL（例: https://your-tasket-domain.example）',
    ],
    storageCreation: {
      steps: [
        'Cloudflare ダッシュボードにログインし、左メニューから「R2 Object Storage」を開きます。',
        '「Create bucket（バケットを作成）」をクリックし、任意のバケット名（例: tasket-backups）を入力して作成します。',
        'バケットは非公開のまま運用します（パブリックアクセス／カスタムドメイン公開は有効にしないでください）。',
      ],
    },
    credentials: {
      intro: 'アカウント全体の管理者権限ではなく、対象バケットのみに限定した最小権限の API トークンを発行します。',
      steps: [
        'R2 の概要ページ右上にある「Manage R2 API Tokens」→「Create API token」をクリックします。',
        'トークン名を入力し、Permissions（権限）で「Object Read & Write」を選択します。',
        'Specify bucket(s)（対象バケットの指定）で「Apply to specific buckets only」を選び、作成したバケットのみを指定します。',
        '必要に応じて TTL（有効期限）を設定し、「Create API Token」をクリックします。',
        '画面に表示される「Access Key ID」「Secret Access Key」「Jurisdiction-specific endpoints for S3 clients（エンドポイント URL）」を安全な場所へ控えます（Secret Access Key は再表示できません）。',
      ],
      callouts: [
        {
          tone: 'warning',
          title: '最小権限の推奨',
          text: '「Admin Read & Write」や「Apply to all buckets」は不要です。対象バケット限定の「Object Read & Write」のみを付与してください。',
        },
      ],
    },
    additionalConfig: {
      intro: 'Web / PWA からブラウザ経由で R2 へアクセスするため、バケットの CORS ポリシーを設定します。Tasket は GET / PUT と署名ヘッダーのみを使用します。',
      steps: [
        '作成したバケットの「Settings（設定）」タブを開き、「CORS Policy」の「Add CORS policy」をクリックします。',
        '以下の JSON を貼り付け、AllowedOrigins に実際の Tasket のオリジン（HTTPS）を指定して保存します。',
      ],
      codeBlocks: [
        {
          id: 'r2-cors',
          label: 'Cloudflare R2 CORS ポリシー（JSON）',
          language: 'json',
          copyable: true,
          code: `[
  {
    "AllowedOrigins": [
      "${ORIGIN_PLACEHOLDER}"
    ],
    "AllowedMethods": [
      "GET",
      "PUT"
    ],
    "AllowedHeaders": [
      "authorization",
      "content-type",
      "x-amz-content-sha256",
      "x-amz-date"
    ],
    "ExposeHeaders": [
      "ETag"
    ],
    "MaxAgeSeconds": 3600
  }
]`,
        },
      ],
      callouts: [
        {
          tone: 'info',
          text: 'ワイルドカード（"*"）は無条件に設定せず、利用しているオリジンのみを許可してください。Android アプリ版（Capacitor）を併用する場合はアプリのオリジン（例: https://localhost）を配列に追加します。',
        },
      ],
    },
    inputFields: [
      {
        field: 'エンドポイント',
        example: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com',
        required: true,
        description: 'R2 の S3 互換エンドポイント URL（末尾にバケット名は含めません）',
        copyable: true,
      },
      {
        field: 'リージョン',
        example: 'auto',
        required: true,
        description: 'Cloudflare R2 では固定で auto を指定します',
        copyable: true,
      },
      {
        field: 'バケット名',
        example: 'tasket-backups',
        required: true,
        description: '作成した R2 バケット名（配下の tasket-backups/ に保存されます）',
      },
      {
        field: 'アクセスキーID',
        example: 'R2 API トークンの Access Key ID',
        required: true,
        description: '対象バケット限定で発行したトークンの Access Key ID',
      },
      {
        field: 'シークレットアクセスキー',
        example: 'R2 API トークンの Secret Access Key',
        required: true,
        description: '発行時に一度だけ表示される Secret Access Key',
      },
      {
        field: 'バックアップ形式',
        example: '圧縮JSON (.json.gz) - 推奨',
        required: true,
        description: '既定は gzip 圧縮。必要に応じて非圧縮 JSON (.json) へ切替可能',
      },
    ],
    testAndFirstBackup: {
      steps: [
        '設定画面で上記項目を入力し、「接続テスト」を押して「接続テストに成功しました」と表示されることを確認します。',
        '「保存」をクリックして設定を登録します。',
        '設定カードの「バックアップを実行」を押し、履歴が成功（保存サイズと圧縮前サイズが表示）になることを確認します。',
        '必要に応じて「バックアップから復元」を開き、アップロードされた .json.gz（および既存の .json）が一覧に表示されることを確認します。',
      ],
    },
    securityNotes: [
      'API トークンは必ず対象バケットのみに限定し、Admin 権限は付与しないでください。',
      'バケットのパブリックアクセス（r2.dev や公開カスタムドメイン）は無効のままにしてください。バックアップには写真・家計・健康データが含まれます。',
      'CORS の AllowedOrigins に "*" を設定せず、実際の Tasket オリジンに限定してください。',
      'Access Key ID・Secret Access Key は第三者へ共有したり、スクリーンショットに含めたりしないでください。漏洩の疑いがある場合は Cloudflare ダッシュボードから直ちにトークンを失効させてください。',
    ],
    troubleshooting: [
      {
        symptom: '接続テストやアップロードで CORS エラー／ネットワークエラーが発生する',
        cause: 'R2 バケットの CORS ポリシー未設定、オリジンの不一致（http/https や末尾スラッシュ）、または必須ヘッダー不足。',
        solution: 'AllowedOrigins に現在のオリジン（末尾スラッシュなし）を設定し、AllowedMethods に GET・PUT、AllowedHeaders に authorization / content-type / x-amz-content-sha256 / x-amz-date が含まれているか確認してください。',
      },
      {
        symptom: 'HTTP 403 Forbidden（SignatureDoesNotMatch / AccessDenied）になる',
        cause: 'リージョンが auto でない、エンドポイント末尾にバケット名まで入れてしまっている、またはトークンの権限・対象バケットが異なる。',
        solution: 'リージョンを auto、エンドポイントを https://<ACCOUNT_ID>.r2.cloudflarestorage.com とし、トークンが対象バケットの Object Read & Write を持つか確認してください。',
      },
      {
        symptom: '大容量バックアップの転送がタイムアウトまたは中断される',
        cause: '不安定なモバイル回線でのアップロード遅延、またはブラウザのメモリ制約。R2 の単一 PUT 上限は 5 GiB であり、Tasket の上限（512 MiB）より十分大きいため容量上限ではありません。',
        solution: 'Wi-Fi 環境で圧縮形式（.json.gz）のまま再実行してください。Tasket の 512 MiB 上限を超える場合は写真データ量が上限に達しています。',
      },
    ],
    officialDocs: [
      { label: 'Cloudflare R2: バケットの作成', url: 'https://developers.cloudflare.com/r2/buckets/create-buckets/' },
      { label: 'Cloudflare R2: API トークンの作成', url: 'https://developers.cloudflare.com/r2/api/tokens/' },
      { label: 'Cloudflare R2: CORS の設定', url: 'https://developers.cloudflare.com/r2/buckets/cors/' },
    ],
  },

  'aws-s3': {
    id: 'aws-s3',
    title: 'AWS S3',
    subtitle: 'Amazon S3 を最小権限 IAM ポリシーと CORS 設定で安全に利用',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'AWS アカウント（S3 バケット作成および IAM ユーザー／ポリシー作成権限）',
      'Tasket を開いている実際のオリジン URL（HTTPS）',
    ],
    storageCreation: {
      steps: [
        'AWS マネジメントコンソールで「S3」を開き、「バケットを作成」をクリックします。',
        'AWS リージョン（例: アジアパシフィック (東京) ap-northeast-1）と一意のバケット名を設定します。',
        '「パブリックアクセスをすべてブロック」はオンのまま維持し、バケットを作成します。',
      ],
    },
    credentials: {
      intro: 'AmazonS3FullAccess などの広範な権限は使わず、対象バケットの tasket-backups/* のみを許可する最小権限 IAM ポリシーを作成します。',
      steps: [
        'IAM コンソールで「ポリシー」→「ポリシーの作成」→「JSON」タブを開き、以下の最小権限ポリシーを作成します（<YOUR_BUCKET_NAME> を実際のバケット名へ置換してください）。',
        'IAM で「ユーザー」→「ユーザーの作成」から専用ユーザー（例: tasket-backup-user）を作成し、手順 1 のポリシーのみをアタッチします。',
        '作成したユーザーの「セキュリティ認証情報」タブから「アクセスキーを作成」（ユースケース: その他）を実行し、Access Key ID と Secret Access Key を控えます。',
      ],
      codeBlocks: [
        {
          id: 'aws-iam-policy',
          label: '最小権限 IAM ポリシー（JSON）',
          language: 'json',
          copyable: true,
          code: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListTasketBackupsPrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::<YOUR_BUCKET_NAME>",
      "Condition": {
        "StringLike": {
          "s3:prefix": [
            "tasket-backups/*"
          ]
        }
      }
    },
    {
      "Sid": "ReadWriteTasketBackups",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::<YOUR_BUCKET_NAME>/tasket-backups/*"
    }
  ]
}`,
        },
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'フルアクセス権限は付与しないでください',
          text: 'AWS ルートユーザーのアクセスキーや AmazonS3FullAccess ポリシーは使用しないでください。削除権限（s3:DeleteObject）も不要です。',
        },
      ],
    },
    additionalConfig: {
      intro: 'S3 バケットの「アクセス許可」タブから CORS を設定します。',
      steps: [
        '対象バケットの「アクセス許可」タブを開き、「Cross-Origin Resource Sharing (CORS)」の「編集」をクリックします。',
        '以下の JSON を貼り付け、AllowedOrigins に実際の Tasket オリジンを指定して保存します。',
      ],
      codeBlocks: [
        {
          id: 'aws-s3-cors',
          label: 'AWS S3 バケット CORS 設定（JSON）',
          language: 'json',
          copyable: true,
          code: `[
  {
    "AllowedHeaders": [
      "authorization",
      "content-type",
      "x-amz-content-sha256",
      "x-amz-date"
    ],
    "AllowedMethods": [
      "GET",
      "PUT"
    ],
    "AllowedOrigins": [
      "${ORIGIN_PLACEHOLDER}"
    ],
    "ExposeHeaders": [
      "ETag"
    ],
    "MaxAgeSeconds": 3600
  }
]`,
        },
      ],
    },
    inputFields: [
      {
        field: 'エンドポイント',
        example: 'https://s3.ap-northeast-1.amazonaws.com',
        required: true,
        description: 'バケットのリージョンに一致するリージョナル S3 エンドポイント（us-east-1 以外はリージョン付きを指定）',
        copyable: true,
      },
      {
        field: 'リージョン',
        example: 'ap-northeast-1',
        required: true,
        description: 'バケットを作成した AWS リージョンコード',
        copyable: true,
      },
      {
        field: 'バケット名',
        example: 'my-tasket-backups',
        required: true,
        description: '作成した S3 バケット名',
      },
      {
        field: 'アクセスキーID',
        example: 'AKIA...',
        required: true,
        description: '最小権限 IAM ユーザーの Access Key ID',
      },
      {
        field: 'シークレットアクセスキー',
        example: 'IAM ユーザーの Secret Access Key',
        required: true,
        description: '最小権限 IAM ユーザーの Secret Access Key',
      },
      {
        field: 'バックアップ形式',
        example: '圧縮JSON (.json.gz) - 推奨',
        required: true,
        description: '既定は gzip 圧縮。非圧縮 JSON (.json) も選択可能',
      },
    ],
    testAndFirstBackup: {
      steps: [
        '設定画面に入力し、「接続テスト」を実行して成功を確認します（tasket-backups/ の一覧取得で検証されます）。',
        '「保存」をクリックして設定を保存します。',
        '「バックアップを実行」で初回バックアップを行い、S3 バケット内の tasket-backups/ 配下に .json.gz が保存されることを確認します。',
      ],
    },
    securityNotes: [
      'AWS ルートアカウントのアクセスキーや AmazonS3FullAccess は絶対に使用しないでください。',
      'バケットの「パブリックアクセスをすべてブロック」およびサーバー側暗号化（SSE-S3 等）を有効に維持してください。',
      'S3 バージョニングやライフサイクルルールを併用すると、誤上書き防止や古い世代のコスト管理に役立ちます。',
      'アクセスキーは第三者へ共有せず、定期的にローテーションしてください。',
    ],
    troubleshooting: [
      {
        symptom: 'HTTP 301 PermanentRedirect や CORS プリフライト失敗が発生する',
        cause: 'エンドポイントのリージョンとバケットの実際のリージョンが一致していない（例: ap-northeast-1 のバケットに https://s3.amazonaws.com を指定）。',
        solution: 'エンドポイントを https://s3.<バケットのリージョン>.amazonaws.com に合わせ、リージョン欄も同一コードを指定してください。',
      },
      {
        symptom: 'HTTP 403 AccessDenied になる',
        cause: 'IAM ポリシーのバケット名置換漏れ、または s3:ListBucket の Condition（s3:prefix: ["tasket-backups/*"]）不足。',
        solution: 'ポリシー内の <YOUR_BUCKET_NAME> が実バケット名と一致しているか確認してください。',
      },
      {
        symptom: '大容量ファイルのアップロードが遅い・タイムアウトする',
        cause: 'AWS S3 の単一 PUT 上限は 5 GiB（Tasket 上限は 512 MiB）のためサイズ上限ではなく回線品質が要因です。',
        solution: 'gzip 圧縮を有効にした状態で安定した Wi-Fi 回線から再試行してください。',
      },
    ],
    officialDocs: [
      { label: 'AWS S3: バケットの作成', url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html' },
      { label: 'AWS S3: CORS の設定', url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/cors.html' },
      { label: 'AWS IAM: アクセス許可ポリシー', url: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html' },
    ],
  },

  'minio-other': {
    id: 'minio-other',
    title: 'MinIO / その他の S3 互換ストレージ',
    subtitle: 'MinIO、Wasabi、Backblaze B2（S3 互換 API）、さくらのオブジェクトストレージ等',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'S3 Signature Version 4 およびパス形式 URL（https://endpoint/bucket/key）に対応した S3 互換ストレージ',
      'HTTPS でアクセス可能なエンドポイント（推奨）',
    ],
    storageCreation: {
      steps: [
        'ご利用のストレージ管理コンソールでバックアップ専用の非公開バケット（例: tasket-backups）を作成します。',
        '外部から匿名アクセスできない（Private）設定になっていることを確認します。',
      ],
    },
    credentials: {
      intro: '管理者キー（ルート認証情報）ではなく、対象バケットのみに権限を絞ったアクセスキー／サービスアカウントを作成します。',
      steps: [
        'MinIO Console の場合は「Access Keys」または「Identity → Users」から専用ユーザーを作成し、対象バケットの tasket-backups/* のみに対し s3:ListBucket・s3:GetObject・s3:PutObject を許可するポリシーを割り当てます。',
        'Wasabi・Backblaze B2 等の外部サービスでも、対象バケット限定・読み書き権限のみのアプリケーションキーを発行します。',
        '発行された Access Key ID と Secret Access Key を控えます。',
      ],
      callouts: [
        {
          tone: 'info',
          text: 'HTTPS 接続時、Tasket は AWS SigV4 の UNSIGNED-PAYLOAD を使って大容量データ（Blob）をメモリコピーせずに送信します。一部ゲートウェイが HTTP 400/501 で拒否した場合や HTTP 接続時は自動でバイナリ SHA-256 署名へフォールバックします（ただしフォールバック時はメモリ消費が増えるため HTTPS 対応エンドポイントを推奨します）。',
        },
      ],
    },
    additionalConfig: {
      intro: 'ブラウザ（PWA）から接続する場合は CORS 設定とリバースプロキシのボディサイズ上限を確認します。',
      steps: [
        'ストレージ側（または前段の Nginx / Caddy 等）で CORS を設定し、実際の Tasket オリジンに対して GET・PUT と必要ヘッダーを許可します。',
        'MinIO を Nginx 等のリバースプロキシ越しに公開している場合は、大容量バックアップ用にボディ上限を引き上げます（例: client_max_body_size 512M;）。',
      ],
      codeBlocks: [
        {
          id: 'minio-cors-env',
          label: 'MinIO 環境変数の例（CORS 許可オリジン）',
          language: 'bash',
          copyable: true,
          code: `MINIO_API_CORS_ALLOW_ORIGIN="${ORIGIN_PLACEHOLDER}"`,
        },
        {
          id: 'minio-nginx-proxy',
          label: 'リバースプロキシ（Nginx）設定例（大容量 PUT 対応）',
          language: 'nginx',
          copyable: true,
          code: `client_max_body_size 512M;
proxy_request_buffering off;`,
        },
      ],
    },
    inputFields: [
      {
        field: 'エンドポイント',
        example: 'https://minio.example.com',
        required: true,
        description: 'パス形式アクセスに対応するベース URL（末尾スラッシュやバケット名は不要）',
        copyable: true,
      },
      {
        field: 'リージョン',
        example: 'us-east-1',
        required: true,
        description: 'サービス指定のリージョン（MinIO の既定は us-east-1）',
        copyable: true,
      },
      {
        field: 'バケット名',
        example: 'tasket-backups',
        required: true,
        description: '作成したバケット名',
      },
      {
        field: 'アクセスキーID',
        example: '発行したアクセスキー',
        required: true,
        description: '専用サービスアカウント／アプリケーションキーの ID',
      },
      {
        field: 'シークレットアクセスキー',
        example: '発行したシークレットキー',
        required: true,
        description: '対応するシークレットキー',
      },
      {
        field: 'バックアップ形式',
        example: '圧縮JSON (.json.gz) - 推奨',
        required: true,
        description: '既定は gzip 圧縮',
      },
    ],
    testAndFirstBackup: {
      steps: [
        '各項目を入力し、「接続テスト」を実行して成功することを確認します。',
        '「保存」後、「バックアップを実行」で初回バックアップが成功することを確認します。',
      ],
    },
    securityNotes: [
      '本番利用では必ず HTTPS（有効な TLS 証明書）を使用してください。平文 HTTP では通信経路上の盗聴リスクに加え、署名処理のメモリ消費も増加します。',
      'MinIO のルートユーザー（MINIO_ROOT_USER）は使用せず、バケット限定のアクセスキーを発行してください。',
      '認証情報は第三者へ共有しないでください。',
    ],
    troubleshooting: [
      {
        symptom: 'HTTPS ではない LAN サーバーへ PWA（HTTPS）から接続できない',
        cause: 'ブラウザの Mixed Content ポリシーにより、HTTPS ページから HTTP エンドポイントへの fetch はブロックされます。',
        solution: 'リバースプロキシ等で有効な HTTPS 証明書を設定してください。',
      },
      {
        symptom: '大容量アップロード時に HTTP 413 Request Entity Too Large が発生する',
        cause: 'Tasket の上限（512 MiB）ではなく、前段のリバースプロキシ（Nginx / Cloudflare 等）のボディサイズ制限に引っかかっています。',
        solution: 'Nginx なら client_max_body_size 512M; を設定し、Cloudflare のプロキシ（オレンジ雲、無料プラン 100 MB 制限）を経由している場合は DNS のみまたは R2 の利用を検討してください。',
      },
      {
        symptom: '400 Bad Request / SignatureDoesNotMatch が出る',
        cause: 'パス形式 URL 非対応（バーチャルホスト形式専用）のエンドポイント、またはリージョン不一致・時刻ずれ。',
        solution: 'パス形式対応のベースエンドポイント URL と正しいリージョンを指定し、サーバー時刻（NTP）が正確か確認してください。',
      },
    ],
    officialDocs: [
      { label: 'MinIO: Server Configuration Settings', url: 'https://min.io/docs/minio/linux/reference/minio-server/settings/core.html' },
      { label: 'Wasabi: S3 API Documentation', url: 'https://docs.wasabi.com/docs/s3-api' },
    ],
  },

  'webdav': {
    id: 'webdav',
    title: 'WebDAV（Nextcloud / ownCloud 等）',
    subtitle: 'HTTP Basic 認証に対応した標準 WebDAV サーバーを利用',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'HTTP Basic 認証に対応した WebDAV サーバー（Nextcloud、ownCloud、Apache/Nginx WebDAV 等）',
      'HTTPS での接続環境（Web / PWA から利用する場合は必須）',
    ],
    storageCreation: {
      steps: [
        'Nextcloud / ownCloud 等にログインし、バックアップ用の専用フォルダ（例: Tasket）を作成するか、既存のルート WebDAV 領域を用意します。',
        'Tasket は指定された WebDAV URL 配下に自動で tasket-backups/ ディレクトリを作成して保存します。',
      ],
      callouts: [
        {
          tone: 'warning',
          title: '非対応のサービス・認証方式',
          text: '現行の Tasket の WebDAV アダプターは「HTTP Basic 認証」のみに対応しています。Box（WebDAV サポート終了済み）や、OAuth 2.0 / JWT / Cookie 認証のみを要求するストレージは利用できません。',
        },
      ],
    },
    credentials: {
      intro: 'メインのログインパスワードではなく、用途別に失効できる「アプリパスワード」の発行を強く推奨します（2 要素認証が有効な場合は必須です）。',
      steps: [
        'Nextcloud の場合: 右上のプロフィールアイコン →「設定（個人設定）」→「セキュリティ」→「デバイスとセッション」を開きます。',
        'アプリ名に「Tasket」などと入力して「新しいアプリパスワードを作成」をクリックします。',
        '表示されたユーザー名とアプリパスワードを控えます。',
        'Nextcloud の WebDAV URL は「ファイル」画面左下の「ファイル設定」から確認できます（例: https://cloud.example.com/remote.php/dav/files/<ユーザー名>/）。',
      ],
    },
    additionalConfig: {
      intro: 'Web / PWA 版から別ドメインの WebDAV サーバーへアクセスする場合は、サーバー／リバースプロキシ側で CORS および大容量 PUT 上限を設定する必要があります。',
      steps: [
        'CORS で実際の Tasket オリジンを許可し、メソッド OPTIONS / PROPFIND / MKCOL / GET / PUT / DELETE とヘッダー Authorization / Content-Type / Depth を許可します。',
        '大容量バックアップ（150 MB〜512 MiB）を扱うため、Nginx（client_max_body_size）、Apache（LimitRequestBody）、PHP（upload_max_filesize / post_max_size）の上限を引き上げます。',
      ],
      codeBlocks: [
        {
          id: 'webdav-url-nextcloud',
          label: 'Nextcloud WebDAV URL の形式例',
          language: 'text',
          copyable: true,
          code: 'https://cloud.example.com/remote.php/dav/files/<username>/',
        },
        {
          id: 'webdav-url-owncloud',
          label: 'ownCloud WebDAV URL の形式例',
          language: 'text',
          copyable: true,
          code: 'https://cloud.example.com/remote.php/webdav/',
        },
        {
          id: 'webdav-nginx-cors',
          label: 'Nginx リバースプロキシ設定例（CORS・大容量 PUT）',
          language: 'nginx',
          copyable: true,
          code: `client_max_body_size 512M;

add_header 'Access-Control-Allow-Origin' '${ORIGIN_PLACEHOLDER}' always;
add_header 'Access-Control-Allow-Methods' 'OPTIONS, PROPFIND, MKCOL, GET, PUT, DELETE' always;
add_header 'Access-Control-Allow-Headers' 'Authorization, Content-Type, Depth' always;`,
        },
      ],
      callouts: [
        {
          tone: 'info',
          text: 'サーバー側でプリフライト（OPTIONS）が認証なしで 204/200 を返せるよう設定してください。なお Tasket の接続テストも OPTIONS リクエストで疎通確認を行います。',
        },
      ],
    },
    inputFields: [
      {
        field: 'WebDAV URL',
        example: 'https://cloud.example.com/remote.php/dav/files/username/',
        required: true,
        description: 'WebDAV ルートまたは専用フォルダの URL（この直下に tasket-backups/ が作成されます）',
        copyable: true,
      },
      {
        field: 'ユーザー名',
        example: 'your-username',
        required: true,
        description: 'WebDAV の Basic 認証ユーザー名',
      },
      {
        field: 'パスワード',
        example: '発行したアプリパスワード',
        required: true,
        description: 'アプリパスワード（メインパスワードの直接利用は非推奨）',
      },
      {
        field: 'バックアップ形式',
        example: '圧縮JSON (.json.gz) - 推奨',
        required: true,
        description: '既定は gzip 圧縮。非圧縮 JSON (.json) も選択可能',
      },
    ],
    testAndFirstBackup: {
      steps: [
        '設定画面に入力し、「接続テスト」を実行して成功することを確認します。',
        '「保存」後、「バックアップを実行」を押し、WebDAV サーバー上に tasket-backups/tasket-backup-*.json.gz が作成されることを確認します。',
      ],
    },
    securityNotes: [
      '必ず HTTPS エンドポイントを使用してください（Basic 認証は Base64 符号化のため平文 HTTP では資格情報が露出します）。',
      'メインパスワードではなく専用のアプリパスワードを発行し、不要になったらサーバー側で即座に失効させてください。',
      'CORS の許可オリジンに "*" を使わず、実際の Tasket オリジンに限定してください。',
      'ユーザー名・アプリパスワードは第三者へ共有しないでください。',
    ],
    troubleshooting: [
      {
        symptom: 'HTTP 413（サーバーのアップロードサイズ上限超過）でバックアップに失敗する',
        cause: 'WebDAV は単一 PUT で送信するため、Web サーバー・PHP・リバースプロキシ（Nginx / Cloudflare 等）のボディサイズ上限を超過しています（Tasket 自体の 512 MiB 上限とは別の制限です）。',
        solution: 'サーバー側の client_max_body_size / LimitRequestBody / upload_max_filesize / post_max_size をバックアップ容量以上（例: 512M）へ引き上げ、gzip 圧縮形式を有効にしてください。',
      },
      {
        symptom: '接続テストや一覧取得（PROPFIND）が CORS エラーで失敗する',
        cause: 'WebDAV 固有メソッド（PROPFIND / MKCOL）や Depth ヘッダーが CORS で許可されていない。',
        solution: 'Access-Control-Allow-Methods に PROPFIND / MKCOL / PUT / GET / OPTIONS / DELETE を、Access-Control-Allow-Headers に Authorization / Content-Type / Depth を含めてください。',
      },
      {
        symptom: 'HTTP 401 Unauthorized になる',
        cause: '2 要素認証が有効なアカウントで通常パスワードを入力している、またはユーザー名／アプリパスワードの誤り。',
        solution: 'Nextcloud / ownCloud のセキュリティ設定からアプリパスワードを新規発行して入力してください。',
      },
    ],
    officialDocs: [
      { label: 'Nextcloud: Accessing Files Using WebDAV', url: 'https://docs.nextcloud.com/server/latest/user_manual/en/files/access_webdav.html' },
      { label: 'ownCloud: Accessing Files Using WebDAV', url: 'https://doc.owncloud.com/server/next/user_manual/files/access_webdav.html' },
    ],
  },

  'dropbox': {
    id: 'dropbox',
    title: 'Dropbox',
    subtitle: 'Dropbox API v2（App folder 最小権限・100 MiB 超は自動分割アップロード対応）',
    supportsCorsOriginHelper: false,
    prerequisites: [
      'Dropbox アカウント',
      'Dropbox App Console（開発者ページ）へのアクセス',
    ],
    storageCreation: {
      intro: 'Full Dropbox（アカウント全体へのアクセス）ではなく、専用フォルダのみに隔離される「App folder」でアプリを作成します。',
      steps: [
        'Dropbox App Console（https://www.dropbox.com/developers/apps）を開き、「Create app」をクリックします。',
        'Choose an API で「Scoped access」を選択します。',
        'Choose the type of access you need で「App folder」を選択します（Dropbox 内に /Apps/<アプリ名>/ が専用領域として自動作成されます）。',
        'アプリ名（例: Tasket-Backup-YourName）を入力し、「Create app」をクリックします。',
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'Full Dropbox は選択しないでください',
          text: 'Tasket は専用フォルダ配下の /tasket-backups/ のみを利用します。他のファイルへアクセスできない「App folder」を選択してください。',
        },
      ],
    },
    credentials: {
      intro: '必要な 4 つのスコープのみを有効化した上で、アクセストークンを発行します。',
      steps: [
        '作成したアプリの「Permissions（権限）」タブを開き、以下の 4 つのみにチェックを入れます: account_info.read / files.metadata.read / files.content.read / files.content.write。',
        '画面下部の「Submit（送信）」ボタンを必ずクリックして権限を確定します（権限変更前に発行したトークンには反映されません）。',
        '「Settings（設定）」タブへ戻り、「OAuth 2」セクションの「Generated access token」にある「Generate」ボタンをクリックしてトークンをコピーします。',
      ],
      callouts: [
        {
          tone: 'warning',
          title: '重要: アクセストークンの有効期限（約 4 時間）と再発行について',
          text: 'Dropbox の仕様変更により、App Console の「Generated access token」で発行されるトークンは約 4 時間で失効する短期トークンです。現行の Tasket は OAuth リフレッシュトークンによる自動更新には未対応のため、失効時（HTTP 401）は App Console で再度「Generate」を実行し、Tasket の設定編集画面でトークンを更新してください。長期間の無人自動バックアップには Cloudflare R2 や AWS S3 の利用を推奨します。',
        },
      ],
    },
    additionalConfig: {
      intro: 'Dropbox API は標準でブラウザ CORS に対応しているため、追加の CORS 設定は不要です。',
      steps: [
        '100 MiB 以下のバックアップは単一アップロード（/2/files/upload）で送信されます。',
        '100 MiB を超える大容量バックアップは、Dropbox の単一上限（150 MB）を回避するため Tasket が自動的に Upload Session API（32 MiB チャンク分割・オフセット復旧・content_hash 完了照合付き）へ切り替えます。',
      ],
    },
    inputFields: [
      {
        field: 'アクセストークン',
        example: 'sl.u.xxxxx...（Generated access token）',
        required: true,
        description: 'Permissions を Submit 後に生成した Dropbox アクセストークン（約 4 時間で失効するため期限切れ時は再発行して更新）',
      },
      {
        field: 'バックアップ形式',
        example: '圧縮JSON (.json.gz) - 推奨',
        required: true,
        description: '既定は gzip 圧縮。非圧縮 JSON (.json) へ切替可能',
      },
    ],
    testAndFirstBackup: {
      steps: [
        'アクセストークンを貼り付け、「接続テスト」をクリックします（account_info.read 権限でアカウント確認を行います）。',
        '「保存」後、「バックアップを実行」を押し、Dropbox の /Apps/<アプリ名>/tasket-backups/ にバックアップが保存されることを確認します。',
      ],
    },
    securityNotes: [
      '「Full Dropbox」ではなく必ず「App folder」を選択し、Tasket の権限を専用フォルダのみへ隔離してください。',
      '必要な 4 権限（account_info.read / files.metadata.read / files.content.read / files.content.write）以外は有効にしないでください。',
      'アクセストークンは第三者へ共有しないでください。漏洩した場合は Dropbox の接続済みアプリ設定から直ちにアクセス権を取り消してください。',
    ],
    troubleshooting: [
      {
        symptom: '数時間後に HTTP 401（expired_access_token）でバックアップ・復元が失敗する',
        cause: 'Generated access token の有効期限（約 4 時間）が切れています。',
        solution: 'Dropbox App Console の Settings → Generated access token で「Generate」を再実行し、Tasket の設定「編集」から新しいトークンを保存してください。無人自動バックアップを行いたい場合は Cloudflare R2 等の S3 互換ストレージをご検討ください。',
      },
      {
        symptom: '接続テストが失敗する、または missing_scope エラーが出る',
        cause: '必要な権限（特に接続テストで使う account_info.read）にチェックが入っていない、またはチェック後に「Submit」せず／Submit 前にトークンを生成した。',
        solution: 'Permissions タブで 4 権限すべてを確認して「Submit」を押し、その後に Settings タブでトークンを再生成してください。',
      },
      {
        symptom: '大容量バックアップ中に通信が途切れた',
        cause: 'Upload Session の途中チャンクや完了処理で一時的な通信断が発生した可能性があります。',
        solution: 'Tasket は 32 MiB チャンク単位でのリトライとオフセット／content_hash 照合を行いますが、回線断が続く場合は安定した Wi-Fi 環境で再実行してください。なお Tasket のサイズ上限は 512 MiB です。',
      },
    ],
    officialDocs: [
      { label: 'Dropbox App Console', url: 'https://www.dropbox.com/developers/apps' },
      { label: 'Dropbox HTTP API Documentation', url: 'https://www.dropbox.com/developers/documentation/http/documentation' },
      { label: 'Dropbox OAuth Guide（短期トークン仕様）', url: 'https://developers.dropbox.com/oauth-guide' },
    ],
  },

  'azure-blob': {
    id: 'azure-blob',
    title: 'Azure Blob Storage',
    subtitle: 'Azure Blob REST API（最小権限 SAS・CORS 設定・100 MiB 超は Put Block 自動分割対応）',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'Microsoft Azure アカウント',
      'Tasket を開いている実際のオリジン URL（HTTPS）',
    ],
    storageCreation: {
      steps: [
        'Azure Portal で「ストレージ アカウント」を開き、Standard（汎用 v2 / StorageV2）のストレージアカウントを作成します（「安全な転送が必須（HTTPS）」は有効のままにします）。',
        '作成したストレージアカウントの左メニュー「データ ストレージ」→「コンテナー」を開き、「+ コンテナー」をクリックします。',
        '名前を tasket-backups（または任意のコンテナ名）、匿名アクセスレベルを「プライベート（匿名アクセスなし）」にして作成します。',
      ],
    },
    credentials: {
      intro: 'ストレージアカウントキー本体は入力せず、権限と有効期限を絞った「Shared Access Signature (SAS)」トークンを発行します。対象コンテナのみに限定できる「コンテナ SAS」が最も安全です。',
      steps: [
        '【推奨: コンテナ SAS】作成したコンテナ（tasket-backups）を開き、左メニュー「設定」→「共有アクセス トークン」を選択します。',
        'アクセス許可で「読み取り (r)」「作成 (c)」「書き込み (w)」「一覧 (l)」の 4 つのみをチェックします（「削除」は不要です）。',
        '開始／有効期限を適切な期間（例: 90〜180 日）に設定し、許可されるプロトコルで「HTTPS のみ」を選択します。',
        '「SAS トークンおよび URL を生成」をクリックし、表示された「Blob SAS トークン」をコピーします（先頭の ? は含まれていても自動除去されます）。',
        '【代替: アカウント SAS を使う場合】ストレージアカウントの「共有アクセス署名」で、許可されたサービス「Blob」、許可されたリソースの種類「コンテナー + オブジェクト」、許可されたアクセス許可「読み取り / 書き込み / 作成 / 一覧」、プロトコル「HTTPS のみ」を選択して生成してください。',
      ],
      callouts: [
        {
          tone: 'warning',
          title: '必要なリソース種別と有効期限に注意',
          text: 'アカウント SAS で「コンテナー」を外すと接続テスト・一覧取得に失敗します。また SAS トークンは有効期限が切れると HTTP 403 になるため、期限前に再発行して Tasket の設定を更新してください。',
        },
      ],
    },
    additionalConfig: {
      intro: 'Web / PWA からブラウザ経由で Azure Blob へ接続するため、Blob service の CORS を必ず設定します。',
      steps: [
        'ストレージアカウントの左メニュー「設定」→「リソース共有 (CORS)」→「Blob service」タブを開きます。',
        '以下の設定値でルールを追加し、「保存」をクリックします。',
      ],
      codeBlocks: [
        {
          id: 'azure-cors-rules',
          label: 'Azure Blob Service CORS 設定値',
          language: 'text',
          copyable: true,
          code: `Allowed origins: ${ORIGIN_PLACEHOLDER}
Allowed methods: GET, PUT, OPTIONS
Allowed headers: content-type, x-ms-blob-type, x-ms-blob-content-type, x-ms-version
Exposed headers: etag, content-length, x-ms-request-id
Max age: 3600`,
        },
      ],
      callouts: [
        {
          tone: 'info',
          text: 'Tasket はすべてのリクエストで x-ms-version: 2023-11-03 を送信し、100 MiB を超えるバックアップは自動で 16 MiB 単位の Put Block + Put Block List へ切り替えます。Allowed headers に x-ms-version と x-ms-blob-content-type が含まれていないとプリフライトが失敗します。',
        },
      ],
    },
    inputFields: [
      {
        field: 'ストレージアカウント名',
        example: 'mytasketstorage',
        required: true,
        description: 'Azure ストレージアカウントの名前（URL 全体ではなくアカウント名のみ）',
      },
      {
        field: 'SASトークン',
        example: 'sp=rwcl&st=...&se=...&spr=https&sv=...&sr=c&sig=...',
        required: true,
        description: 'コンテナ SAS（またはアカウント SAS）トークン文字列（先頭の ? は有無どちらも可）',
      },
      {
        field: 'コンテナ名',
        example: 'tasket-backups',
        required: true,
        description: '作成したプライベートコンテナ名（配下の backups/ に保存されます）',
        copyable: true,
      },
      {
        field: 'バックアップ形式',
        example: '圧縮JSON (.json.gz) - 推奨',
        required: true,
        description: '既定は gzip 圧縮。非圧縮 JSON (.json) も選択可能',
      },
    ],
    testAndFirstBackup: {
      steps: [
        '上記を入力し、「接続テスト」を実行して成功を確認します。',
        '「保存」後、「バックアップを実行」を押し、コンテナ内の backups/ 配下に .json.gz ファイルが保存されることを確認します。',
      ],
    },
    securityNotes: [
      'アカウントキー本体ではなく、権限（r/w/c/l）と有効期限を限定した SAS トークンを使用してください。',
      'コンテナのパブリック匿名アクセスは無効（プライベート）のままにし、SAS は必ず「HTTPS のみ」で発行してください。',
      'CORS の Allowed origins には "*" を無条件に設定せず、実際の Tasket オリジンを指定してください。',
      'SAS トークンは URL クエリに含まれる認証情報そのものです。第三者へ共有したりログへ貼り付けたりしないでください。',
    ],
    troubleshooting: [
      {
        symptom: 'HTTP 403 AuthenticationFailed / AuthorizationPermissionMismatch になる',
        cause: 'SAS トークンの有効期限切れ、必要な権限（r / w / c / l）またはリソース種別（Container + Object）の不足、あるいはシステム時刻のずれ。',
        solution: 'SAS トークンの有効期限・権限（読み取り・書き込み・作成・一覧）を確認し、再生成したトークンを Tasket の設定編集画面で上書き保存してください。',
      },
      {
        symptom: 'CORS エラーで接続テストやアップロードが失敗する',
        cause: 'Blob service の CORS 未設定、または Allowed headers に x-ms-version / x-ms-blob-type / x-ms-blob-content-type / content-type が不足している。',
        solution: 'Blob service の CORS 設定に実際のオリジンと上記 4 ヘッダー、および GET / PUT / OPTIONS メソッドを設定して保存してください。',
      },
      {
        symptom: '100 MiB を超える大容量バックアップの確定（Put Block List）で失敗する',
        cause: 'SAS 権限に「作成 (c)」または「書き込み (w)」が不足している、あるいは CORS で x-ms-blob-content-type が許可されていない。',
        solution: 'SAS に r/w/c/l すべてを付与し、CORS の Allowed headers に x-ms-blob-content-type を追加してください。',
      },
    ],
    officialDocs: [
      { label: 'Azure Blob Storage: クイックスタート（Portal）', url: 'https://learn.microsoft.com/azure/storage/blobs/storage-quickstart-blobs-portal' },
      { label: 'Azure Storage: Shared Access Signatures (SAS) の概要', url: 'https://learn.microsoft.com/azure/storage/common/storage-sas-overview' },
      { label: 'Azure Storage: CORS のサポートと設定', url: 'https://learn.microsoft.com/rest/api/storageservices/cross-origin-resource-sharing--cors--support-for-the-azure-storage-services' },
    ],
  },
}

const EN_MANUALS: Record<ManualServiceId, ServiceManual> = {
  'cloudflare-r2': {
    id: 'cloudflare-r2',
    title: 'Cloudflare R2',
    subtitle: 'S3-compatible API with zero egress fees (recommended for large PWA backups)',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'A Cloudflare account with R2 Object Storage enabled',
      'The exact HTTPS origin URL where you access Tasket (e.g. https://your-tasket-domain.example)',
    ],
    storageCreation: {
      steps: [
        'Sign in to the Cloudflare Dashboard and open "R2 Object Storage" from the sidebar.',
        'Click "Create bucket", enter a bucket name (e.g. tasket-backups), and create it.',
        'Keep the bucket private — do not enable public r2.dev access or a public custom domain.',
      ],
    },
    credentials: {
      intro: 'Create a least-privilege API token scoped strictly to your backup bucket instead of an account-wide Admin token.',
      steps: [
        'On the R2 overview page, select "Manage R2 API Tokens" → "Create API token".',
        'Enter a token name and choose "Object Read & Write" under Permissions.',
        'Under "Specify bucket(s)", select "Apply to specific buckets only" and pick only your backup bucket.',
        'Optionally set a TTL expiration and click "Create API Token".',
        'Copy the "Access Key ID", "Secret Access Key", and the S3 client endpoint URL (the secret key is shown only once).',
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'Use least privilege',
          text: 'Do not grant "Admin Read & Write" or "Apply to all buckets". Bucket-scoped "Object Read & Write" is sufficient.',
        },
      ],
    },
    additionalConfig: {
      intro: 'Configure a CORS policy on the bucket so Tasket (Web/PWA) can send signed GET and PUT requests from your browser.',
      steps: [
        'Open your bucket’s "Settings" tab and click "Add CORS policy" under CORS Policy.',
        'Paste the JSON below with your actual HTTPS Tasket origin in AllowedOrigins, then save.',
      ],
      codeBlocks: [
        {
          id: 'r2-cors',
          label: 'Cloudflare R2 CORS Policy (JSON)',
          language: 'json',
          copyable: true,
          code: `[
  {
    "AllowedOrigins": [
      "${ORIGIN_PLACEHOLDER}"
    ],
    "AllowedMethods": [
      "GET",
      "PUT"
    ],
    "AllowedHeaders": [
      "authorization",
      "content-type",
      "x-amz-content-sha256",
      "x-amz-date"
    ],
    "ExposeHeaders": [
      "ETag"
    ],
    "MaxAgeSeconds": 3600
  }
]`,
        },
      ],
      callouts: [
        {
          tone: 'info',
          text: 'Avoid wildcard "*" origins. If you also use the Capacitor Android app, add its origin (e.g. https://localhost) to AllowedOrigins.',
        },
      ],
    },
    inputFields: [
      {
        field: 'Endpoint',
        example: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com',
        required: true,
        description: 'R2 S3-compatible endpoint URL (do not include the bucket name at the end)',
        copyable: true,
      },
      {
        field: 'Region',
        example: 'auto',
        required: true,
        description: 'Always set to auto for Cloudflare R2',
        copyable: true,
      },
      {
        field: 'Bucket Name',
        example: 'tasket-backups',
        required: true,
        description: 'Your R2 bucket name (files are stored under tasket-backups/)',
      },
      {
        field: 'Access Key ID',
        example: 'R2 API Token Access Key ID',
        required: true,
        description: 'Access Key ID from the bucket-scoped R2 token',
      },
      {
        field: 'Secret Access Key',
        example: 'R2 API Token Secret Access Key',
        required: true,
        description: 'Secret Access Key displayed when creating the token',
      },
      {
        field: 'Backup Format',
        example: 'Compressed JSON (.json.gz) - Recommended',
        required: true,
        description: 'Defaults to gzip; can be switched to uncompressed JSON (.json)',
      },
    ],
    testAndFirstBackup: {
      steps: [
        'Enter the fields above and click "Test Connection" to confirm connectivity.',
        'Click "Save" to store the encrypted configuration.',
        'Click "Run Backup" on the config card and verify a successful entry appears in Backup History with both compressed and uncompressed sizes.',
        'Open "Restore from Backup" to confirm your .json.gz (and any older .json) backups appear in the list.',
      ],
    },
    securityNotes: [
      'Always restrict the R2 API token to the single backup bucket with "Object Read & Write" only.',
      'Keep public bucket access disabled — backups contain personal photos, finances, and health records.',
      'Restrict CORS AllowedOrigins to your exact Tasket origin rather than "*".',
      'Never share your Access Key ID or Secret Access Key with anyone. Revoke the token immediately if compromised.',
    ],
    troubleshooting: [
      {
        symptom: 'CORS or network error during connection test or upload',
        cause: 'Missing CORS policy, origin mismatch (scheme or trailing slash), or missing required headers.',
        solution: 'Ensure AllowedOrigins matches your exact origin (without trailing slash) and includes methods GET, PUT and headers authorization, content-type, x-amz-content-sha256, x-amz-date.',
      },
      {
        symptom: 'HTTP 403 Forbidden (SignatureDoesNotMatch / AccessDenied)',
        cause: 'Region is not set to auto, bucket name was appended to the endpoint URL, or token permissions do not cover the bucket.',
        solution: 'Set Region to auto, set Endpoint to https://<ACCOUNT_ID>.r2.cloudflarestorage.com, and verify the token has Object Read & Write on that bucket.',
      },
      {
        symptom: 'Large backup upload times out or disconnects',
        cause: 'Unstable mobile connection rather than an R2 size cap (R2 supports single PUT up to 5 GiB, well above Tasket’s 512 MiB limit).',
        solution: 'Retry over Wi-Fi with gzip compression (.json.gz) enabled.',
      },
    ],
    officialDocs: [
      { label: 'Cloudflare R2: Create buckets', url: 'https://developers.cloudflare.com/r2/buckets/create-buckets/' },
      { label: 'Cloudflare R2: API tokens', url: 'https://developers.cloudflare.com/r2/api/tokens/' },
      { label: 'Cloudflare R2: Configure CORS', url: 'https://developers.cloudflare.com/r2/buckets/cors/' },
    ],
  },

  'aws-s3': {
    id: 'aws-s3',
    title: 'AWS S3',
    subtitle: 'Amazon S3 configured with a least-privilege IAM policy and CORS',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'An AWS account with permissions to create an S3 bucket and an IAM user/policy',
      'The exact HTTPS origin URL where you access Tasket',
    ],
    storageCreation: {
      steps: [
        'Open "S3" in the AWS Management Console and click "Create bucket".',
        'Choose your AWS Region (e.g. ap-northeast-1) and a globally unique bucket name.',
        'Keep "Block all public access" enabled and create the bucket.',
      ],
    },
    credentials: {
      intro: 'Do not attach AmazonS3FullAccess. Create a dedicated IAM policy limited to the tasket-backups/* prefix of your bucket.',
      steps: [
        'In the IAM console, open "Policies" → "Create policy" → "JSON" and create the policy below (replace <YOUR_BUCKET_NAME>).',
        'Create a dedicated IAM user (e.g. tasket-backup-user) and attach only that custom policy.',
        'Open the user’s "Security credentials" tab, create an access key (Use case: Other), and record the Access Key ID and Secret Access Key.',
      ],
      codeBlocks: [
        {
          id: 'aws-iam-policy',
          label: 'Least-Privilege IAM Policy (JSON)',
          language: 'json',
          copyable: true,
          code: `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ListTasketBackupsPrefix",
      "Effect": "Allow",
      "Action": "s3:ListBucket",
      "Resource": "arn:aws:s3:::<YOUR_BUCKET_NAME>",
      "Condition": {
        "StringLike": {
          "s3:prefix": [
            "tasket-backups/*"
          ]
        }
      }
    },
    {
      "Sid": "ReadWriteTasketBackups",
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject"
      ],
      "Resource": "arn:aws:s3:::<YOUR_BUCKET_NAME>/tasket-backups/*"
    }
  ]
}`,
        },
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'Avoid over-privileged IAM policies',
          text: 'Never use AWS root user keys or AmazonS3FullAccess. Delete permission (s3:DeleteObject) is not required by Tasket.',
        },
      ],
    },
    additionalConfig: {
      intro: 'Configure CORS on the S3 bucket under the Permissions tab.',
      steps: [
        'Open the bucket’s "Permissions" tab and edit "Cross-origin resource sharing (CORS)".',
        'Paste the JSON below with your exact HTTPS Tasket origin and save.',
      ],
      codeBlocks: [
        {
          id: 'aws-s3-cors',
          label: 'AWS S3 Bucket CORS Configuration (JSON)',
          language: 'json',
          copyable: true,
          code: `[
  {
    "AllowedHeaders": [
      "authorization",
      "content-type",
      "x-amz-content-sha256",
      "x-amz-date"
    ],
    "AllowedMethods": [
      "GET",
      "PUT"
    ],
    "AllowedOrigins": [
      "${ORIGIN_PLACEHOLDER}"
    ],
    "ExposeHeaders": [
      "ETag"
    ],
    "MaxAgeSeconds": 3600
  }
]`,
        },
      ],
    },
    inputFields: [
      {
        field: 'Endpoint',
        example: 'https://s3.ap-northeast-1.amazonaws.com',
        required: true,
        description: 'Regional S3 endpoint matching your bucket’s region',
        copyable: true,
      },
      {
        field: 'Region',
        example: 'ap-northeast-1',
        required: true,
        description: 'AWS Region code where the bucket resides',
        copyable: true,
      },
      {
        field: 'Bucket Name',
        example: 'my-tasket-backups',
        required: true,
        description: 'Your S3 bucket name',
      },
      {
        field: 'Access Key ID',
        example: 'AKIA...',
        required: true,
        description: 'Access Key ID of the least-privilege IAM user',
      },
      {
        field: 'Secret Access Key',
        example: 'IAM user Secret Access Key',
        required: true,
        description: 'Secret Access Key of the least-privilege IAM user',
      },
      {
        field: 'Backup Format',
        example: 'Compressed JSON (.json.gz) - Recommended',
        required: true,
        description: 'Defaults to gzip; uncompressed JSON (.json) is also supported',
      },
    ],
    testAndFirstBackup: {
      steps: [
        'Enter the settings and click "Test Connection" (verifies s3:ListBucket on tasket-backups/).',
        'Click "Save", then run your first backup via "Run Backup" and confirm a .json.gz object is created under tasket-backups/.',
      ],
    },
    securityNotes: [
      'Never use AWS root credentials or AmazonS3FullAccess.',
      'Keep "Block all public access" and server-side encryption (SSE-S3/KMS) enabled.',
      'Consider enabling S3 lifecycle rules to manage storage cost for older backups.',
      'Never share your IAM access keys with third parties and rotate them periodically.',
    ],
    troubleshooting: [
      {
        symptom: 'HTTP 301 PermanentRedirect or CORS preflight failure',
        cause: 'Endpoint region does not match the bucket’s actual region (e.g. using https://s3.amazonaws.com for an ap-northeast-1 bucket).',
        solution: 'Set Endpoint to https://s3.<bucket-region>.amazonaws.com and match the Region field.',
      },
      {
        symptom: 'HTTP 403 AccessDenied',
        cause: 'Bucket placeholder not replaced in IAM policy, or missing s3:prefix condition for tasket-backups/*.',
        solution: 'Verify <YOUR_BUCKET_NAME> matches your exact bucket name in both policy statements.',
      },
      {
        symptom: 'Slow or timed-out large upload',
        cause: 'Network instability rather than S3’s 5 GiB single PUT limit (Tasket’s limit is 512 MiB).',
        solution: 'Keep gzip compression enabled and retry over a stable Wi-Fi connection.',
      },
    ],
    officialDocs: [
      { label: 'AWS S3: Creating a bucket', url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/create-bucket-overview.html' },
      { label: 'AWS S3: Configuring CORS', url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/cors.html' },
      { label: 'AWS IAM: Access policies', url: 'https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies.html' },
    ],
  },

  'minio-other': {
    id: 'minio-other',
    title: 'MinIO / Other S3-Compatible',
    subtitle: 'MinIO, Wasabi, Backblaze B2 (S3-compatible API), and other SigV4 services',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'An S3-compatible service supporting AWS Signature Version 4 and path-style URLs (https://endpoint/bucket/key)',
      'An HTTPS endpoint (strongly recommended)',
    ],
    storageCreation: {
      steps: [
        'Create a dedicated private bucket (e.g. tasket-backups) in your storage console.',
        'Confirm anonymous public access is disabled.',
      ],
    },
    credentials: {
      intro: 'Create a dedicated service account or application key restricted to the backup bucket instead of using root credentials.',
      steps: [
        'In MinIO Console, create a dedicated user/access key with a policy granting only s3:ListBucket, s3:GetObject, and s3:PutObject on your bucket’s tasket-backups/* prefix.',
        'On external services (Wasabi, Backblaze B2, etc.), create a bucket-scoped read/write application key.',
        'Save the generated Access Key ID and Secret Access Key.',
      ],
      callouts: [
        {
          tone: 'info',
          text: 'Over HTTPS, Tasket uploads blobs using AWS SigV4 UNSIGNED-PAYLOAD to avoid duplicating large files in memory. If a gateway rejects UNSIGNED-PAYLOAD (HTTP 400/501) or over plain HTTP, Tasket automatically falls back to binary SHA-256 signing (which requires extra memory).',
        },
      ],
    },
    additionalConfig: {
      intro: 'Configure CORS and reverse-proxy upload size limits when accessing from Web/PWA.',
      steps: [
        'Allow your actual Tasket origin, methods GET and PUT, and headers authorization, content-type, x-amz-content-sha256, x-amz-date.',
        'If hosting MinIO behind Nginx/Caddy, raise the proxy request body limit (e.g. client_max_body_size 512M;) to support large backups.',
      ],
      codeBlocks: [
        {
          id: 'minio-cors-env',
          label: 'MinIO CORS Environment Variable Example',
          language: 'bash',
          copyable: true,
          code: `MINIO_API_CORS_ALLOW_ORIGIN="${ORIGIN_PLACEHOLDER}"`,
        },
        {
          id: 'minio-nginx-proxy',
          label: 'Nginx Reverse Proxy Example (Large PUT)',
          language: 'nginx',
          copyable: true,
          code: `client_max_body_size 512M;
proxy_request_buffering off;`,
        },
      ],
    },
    inputFields: [
      {
        field: 'Endpoint',
        example: 'https://minio.example.com',
        required: true,
        description: 'Base URL supporting path-style access (without bucket name)',
        copyable: true,
      },
      {
        field: 'Region',
        example: 'us-east-1',
        required: true,
        description: 'Service region (MinIO defaults to us-east-1)',
        copyable: true,
      },
      {
        field: 'Bucket Name',
        example: 'tasket-backups',
        required: true,
        description: 'Target bucket name',
      },
      {
        field: 'Access Key ID',
        example: 'Generated Access Key',
        required: true,
        description: 'Dedicated bucket-scoped access key',
      },
      {
        field: 'Secret Access Key',
        example: 'Generated Secret Key',
        required: true,
        description: 'Corresponding secret key',
      },
      {
        field: 'Backup Format',
        example: 'Compressed JSON (.json.gz) - Recommended',
        required: true,
        description: 'Defaults to gzip compression',
      },
    ],
    testAndFirstBackup: {
      steps: [
        'Enter the fields above and click "Test Connection" to confirm access.',
        'Click "Save" and run "Run Backup" to verify your first upload succeeds.',
      ],
    },
    securityNotes: [
      'Always use HTTPS with a valid TLS certificate in production.',
      'Never use MinIO root credentials (MINIO_ROOT_USER); create a bucket-scoped access key.',
      'Never share your access keys with third parties.',
    ],
    troubleshooting: [
      {
        symptom: 'Browser blocks connection to an HTTP LAN server',
        cause: 'Mixed Content restrictions block HTTP fetch requests from an HTTPS PWA.',
        solution: 'Serve your S3-compatible endpoint over HTTPS with a valid certificate.',
      },
      {
        symptom: 'HTTP 413 Request Entity Too Large during large upload',
        cause: 'A reverse proxy (Nginx, Apache, Cloudflare proxy 100 MB Free limit) rejected the request body size — separate from Tasket’s 512 MiB limit.',
        solution: 'Increase client_max_body_size (e.g. 512M) on your proxy, or bypass Cloudflare orange-cloud proxying for large uploads.',
      },
      {
        symptom: 'HTTP 400 Bad Request / SignatureDoesNotMatch',
        cause: 'Endpoint requires virtual-hosted-style URLs, region mismatch, or server clock skew.',
        solution: 'Verify path-style endpoint URL, Region setting, and NTP clock synchronization on the server.',
      },
    ],
    officialDocs: [
      { label: 'MinIO: Server Configuration Settings', url: 'https://min.io/docs/minio/linux/reference/minio-server/settings/core.html' },
      { label: 'Wasabi: S3 API Documentation', url: 'https://docs.wasabi.com/docs/s3-api' },
    ],
  },

  'webdav': {
    id: 'webdav',
    title: 'WebDAV (Nextcloud / ownCloud)',
    subtitle: 'Standard WebDAV servers supporting HTTP Basic Authentication',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'A WebDAV server supporting HTTP Basic Authentication (Nextcloud, ownCloud, Apache/Nginx WebDAV, etc.)',
      'HTTPS access (required for Web/PWA usage)',
    ],
    storageCreation: {
      steps: [
        'Sign in to Nextcloud / ownCloud and optionally create a dedicated folder (e.g. Tasket) for backups.',
        'Tasket automatically creates a tasket-backups/ directory under the WebDAV URL you configure.',
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'Unsupported services & authentication methods',
          text: 'Tasket’s WebDAV adapter supports HTTP Basic Authentication only. Services that discontinued WebDAV (such as Box) or require OAuth 2.0 / JWT / cookie-only authentication are not supported.',
        },
      ],
    },
    credentials: {
      intro: 'Generate a dedicated App Password instead of using your primary login password (mandatory when 2FA is enabled).',
      steps: [
        'In Nextcloud: click your avatar → "Personal settings" → "Security" → "Devices & sessions".',
        'Enter an app name such as "Tasket" and click "Create new app password".',
        'Copy the generated username and app password.',
        'Find your WebDAV URL in Nextcloud under "Files" → bottom-left "Files settings" (e.g. https://cloud.example.com/remote.php/dav/files/<username>/).',
      ],
    },
    additionalConfig: {
      intro: 'For Web/PWA access across origins, configure CORS headers and increase upload body limits on your server/reverse proxy.',
      steps: [
        'Allow your exact Tasket origin, methods OPTIONS, PROPFIND, MKCOL, GET, PUT, DELETE, and headers Authorization, Content-Type, Depth.',
        'For large backups (150 MB–512 MiB), raise request body limits on Nginx (client_max_body_size), Apache (LimitRequestBody), and PHP (upload_max_filesize / post_max_size).',
      ],
      codeBlocks: [
        {
          id: 'webdav-url-nextcloud',
          label: 'Nextcloud WebDAV URL Example',
          language: 'text',
          copyable: true,
          code: 'https://cloud.example.com/remote.php/dav/files/<username>/',
        },
        {
          id: 'webdav-url-owncloud',
          label: 'ownCloud WebDAV URL Example',
          language: 'text',
          copyable: true,
          code: 'https://cloud.example.com/remote.php/webdav/',
        },
        {
          id: 'webdav-nginx-cors',
          label: 'Nginx Reverse Proxy Example (CORS & Large PUT)',
          language: 'nginx',
          copyable: true,
          code: `client_max_body_size 512M;

add_header 'Access-Control-Allow-Origin' '${ORIGIN_PLACEHOLDER}' always;
add_header 'Access-Control-Allow-Methods' 'OPTIONS, PROPFIND, MKCOL, GET, PUT, DELETE' always;
add_header 'Access-Control-Allow-Headers' 'Authorization, Content-Type, Depth' always;`,
        },
      ],
      callouts: [
        {
          tone: 'info',
          text: 'Make sure CORS preflight (OPTIONS) requests succeed without requiring authentication. Tasket’s connection test also uses OPTIONS.',
        },
      ],
    },
    inputFields: [
      {
        field: 'WebDAV URL',
        example: 'https://cloud.example.com/remote.php/dav/files/username/',
        required: true,
        description: 'WebDAV root or subfolder URL (tasket-backups/ is created inside it)',
        copyable: true,
      },
      {
        field: 'Username',
        example: 'your-username',
        required: true,
        description: 'HTTP Basic Auth username',
      },
      {
        field: 'Password',
        example: 'Generated App Password',
        required: true,
        description: 'Dedicated App Password (avoid using your primary login password)',
      },
      {
        field: 'Backup Format',
        example: 'Compressed JSON (.json.gz) - Recommended',
        required: true,
        description: 'Defaults to gzip; uncompressed JSON (.json) is also supported',
      },
    ],
    testAndFirstBackup: {
      steps: [
        'Enter the settings above and click "Test Connection" to confirm success.',
        'Click "Save", then run "Run Backup" and verify tasket-backups/tasket-backup-*.json.gz is created on your WebDAV server.',
      ],
    },
    securityNotes: [
      'Always use HTTPS — HTTP Basic Auth transmits Base64-encoded credentials that are exposed over plain HTTP.',
      'Use a dedicated App Password so you can revoke Tasket’s access independently without changing your main account password.',
      'Specify your exact Tasket origin in CORS instead of "*".',
      'Never share your username or app password with third parties.',
    ],
    troubleshooting: [
      {
        symptom: 'Upload fails with HTTP 413 (Request Entity Too Large)',
        cause: 'WebDAV uploads in a single PUT; your web server, PHP, or reverse proxy (Nginx / Cloudflare) rejected the payload size. This is separate from Tasket’s 512 MiB limit.',
        solution: 'Raise client_max_body_size, LimitRequestBody, upload_max_filesize, and post_max_size (e.g. 512M), and keep gzip compression enabled.',
      },
      {
        symptom: 'Connection test or PROPFIND fails with a CORS error',
        cause: 'WebDAV methods (PROPFIND / MKCOL) or the Depth header are missing from CORS configuration.',
        solution: 'Add OPTIONS, PROPFIND, MKCOL, GET, PUT, DELETE to Access-Control-Allow-Methods and Authorization, Content-Type, Depth to Access-Control-Allow-Headers.',
      },
      {
        symptom: 'HTTP 401 Unauthorized',
        cause: 'Using your main password on a 2FA-enabled account, or typo in username/app password.',
        solution: 'Generate a fresh App Password in Nextcloud/ownCloud security settings and update Tasket.',
      },
    ],
    officialDocs: [
      { label: 'Nextcloud: Accessing Files Using WebDAV', url: 'https://docs.nextcloud.com/server/latest/user_manual/en/files/access_webdav.html' },
      { label: 'ownCloud: Accessing Files Using WebDAV', url: 'https://doc.owncloud.com/server/next/user_manual/files/access_webdav.html' },
    ],
  },

  'dropbox': {
    id: 'dropbox',
    title: 'Dropbox',
    subtitle: 'Dropbox API v2 (least-privilege App folder; automatic chunked Upload Session > 100 MiB)',
    supportsCorsOriginHelper: false,
    prerequisites: [
      'A Dropbox account',
      'Access to the Dropbox App Console',
    ],
    storageCreation: {
      intro: 'Choose "App folder" rather than "Full Dropbox" so Tasket is isolated to its own folder.',
      steps: [
        'Open the Dropbox App Console (https://www.dropbox.com/developers/apps) and click "Create app".',
        'Under "Choose an API", select "Scoped access".',
        'Under "Choose the type of access you need", select "App folder" (creates an isolated /Apps/<AppName>/ folder).',
        'Enter a unique app name (e.g. Tasket-Backup-YourName) and click "Create app".',
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'Do not select "Full Dropbox"',
          text: 'Tasket only needs /tasket-backups/ inside its dedicated App folder. Avoid granting access to all files in your Dropbox.',
        },
      ],
    },
    credentials: {
      intro: 'Enable only the 4 required scopes, save them with Submit, and then generate an access token.',
      steps: [
        'Open the app’s "Permissions" tab and check only these 4 scopes: account_info.read, files.metadata.read, files.content.read, files.content.write.',
        'Click "Submit" at the bottom of the Permissions tab before generating a token (changes do not apply retroactively to existing tokens).',
        'Switch to the "Settings" tab, scroll to "OAuth 2" → "Generated access token", click "Generate", and copy the token.',
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'Important: ~4-Hour Token Expiration & Re-issuing',
          text: 'Dropbox’s "Generated access token" is short-lived and expires after roughly 4 hours. Tasket does not currently implement automatic OAuth refresh tokens. When a token expires (HTTP 401), return to Dropbox App Console → Settings → click "Generate", then edit your Tasket backup config and paste the new token. For unattended scheduled auto-backups, consider Cloudflare R2 or AWS S3.',
        },
      ],
    },
    additionalConfig: {
      intro: 'No extra CORS setup is needed — Dropbox API natively supports browser CORS requests.',
      steps: [
        'Backups up to 100 MiB are uploaded in a single request (/2/files/upload).',
        'Backups larger than 100 MiB automatically switch to Dropbox Upload Session API (32 MiB chunks with offset recovery and content_hash verification) to avoid Dropbox’s 150 MB single-upload cap.',
      ],
    },
    inputFields: [
      {
        field: 'Access Token',
        example: 'sl.u.xxxxx... (Generated access token)',
        required: true,
        description: 'Token generated after clicking Submit on Permissions (expires in ~4 hours; re-generate and update when expired)',
      },
      {
        field: 'Backup Format',
        example: 'Compressed JSON (.json.gz) - Recommended',
        required: true,
        description: 'Defaults to gzip; can be switched to uncompressed JSON (.json)',
      },
    ],
    testAndFirstBackup: {
      steps: [
        'Paste your access token and click "Test Connection" (verifies account_info.read).',
        'Click "Save", then run "Run Backup" and confirm the backup file appears under /Apps/<AppName>/tasket-backups/ in Dropbox.',
      ],
    },
    securityNotes: [
      'Always use "App folder" instead of "Full Dropbox" to keep your other Dropbox files isolated.',
      'Enable only the 4 required permissions (account_info.read, files.metadata.read, files.content.read, files.content.write).',
      'Never share your access token with third parties. If leaked, revoke the app immediately in Dropbox security settings.',
    ],
    troubleshooting: [
      {
        symptom: 'HTTP 401 (expired_access_token) after a few hours',
        cause: 'Dropbox Generated access tokens expire after approximately 4 hours.',
        solution: 'Open Dropbox App Console → Settings → click "Generate", then edit your config in Tasket and save the new token. For unattended long-term auto-backups, use Cloudflare R2 or AWS S3.',
      },
      {
        symptom: 'Connection test fails or returns missing_scope',
        cause: 'One of the 4 required scopes (such as account_info.read) was not checked, or the token was generated before clicking "Submit".',
        solution: 'Verify all 4 scopes on the Permissions tab, click "Submit", and then generate a new token on the Settings tab.',
      },
      {
        symptom: 'Large backup fails mid-transfer',
        cause: 'Persistent network interruption during chunked Upload Session transfer.',
        solution: 'Tasket automatically retries 32 MiB chunks and verifies offset/content_hash, but retry on a stable Wi-Fi connection if the network stays down. Note that Tasket’s own backup limit is 512 MiB.',
      },
    ],
    officialDocs: [
      { label: 'Dropbox App Console', url: 'https://www.dropbox.com/developers/apps' },
      { label: 'Dropbox HTTP API Documentation', url: 'https://www.dropbox.com/developers/documentation/http/documentation' },
      { label: 'Dropbox OAuth Guide (Short-lived tokens)', url: 'https://developers.dropbox.com/oauth-guide' },
    ],
  },

  'azure-blob': {
    id: 'azure-blob',
    title: 'Azure Blob Storage',
    subtitle: 'Azure Blob REST API (least-privilege SAS, Blob CORS, automatic Put Block > 100 MiB)',
    supportsCorsOriginHelper: true,
    prerequisites: [
      'A Microsoft Azure account',
      'The exact HTTPS origin URL where you access Tasket',
    ],
    storageCreation: {
      steps: [
        'In the Azure Portal, create a Standard general-purpose v2 (StorageV2) Storage Account with "Require secure transfer for REST API operations" (HTTPS) enabled.',
        'Go to "Data storage" → "Containers" and click "+ Container".',
        'Name it tasket-backups (or your preferred name) and set Anonymous access level to "Private (no anonymous access)".',
      ],
    },
    credentials: {
      intro: 'Never use a Storage Account Key directly. Generate a time-limited, least-privilege Shared Access Signature (SAS) token — a container-level SAS is the most restrictive option.',
      steps: [
        'Recommended (Container SAS): Open your container (tasket-backups) → "Settings" → "Shared access tokens".',
        'Check only these 4 permissions: Read (r), Create (c), Write (w), List (l). Delete permission is not needed.',
        'Set an appropriate expiration period (e.g. 90–180 days) and select "HTTPS only" under Allowed protocols.',
        'Click "Generate SAS token and URL" and copy the "Blob SAS token" (a leading ? is stripped automatically if present).',
        'Alternative (Account SAS): Under Storage Account → "Shared access signature", enable Allowed services: Blob, Allowed resource types: Container & Object, Permissions: Read / Write / Create / List, Protocols: HTTPS only.',
      ],
      callouts: [
        {
          tone: 'warning',
          title: 'Required resource types & SAS rotation',
          text: 'For Account SAS, both Container (for connection test and listing) and Object (for upload/download) must be checked. When the SAS expires (HTTP 403), generate a new SAS and update your Tasket config.',
        },
      ],
    },
    additionalConfig: {
      intro: 'Configure CORS on the Blob service so your browser (Web/PWA) can reach Azure Blob Storage.',
      steps: [
        'In your Storage Account, open "Settings" → "Resource sharing (CORS)" → "Blob service" tab.',
        'Add a rule with the values below and click "Save".',
      ],
      codeBlocks: [
        {
          id: 'azure-cors-rules',
          label: 'Azure Blob Service CORS Rule',
          language: 'text',
          copyable: true,
          code: `Allowed origins: ${ORIGIN_PLACEHOLDER}
Allowed methods: GET, PUT, OPTIONS
Allowed headers: content-type, x-ms-blob-type, x-ms-blob-content-type, x-ms-version
Exposed headers: etag, content-length, x-ms-request-id
Max age: 3600`,
        },
      ],
      callouts: [
        {
          tone: 'info',
          text: 'Tasket sends x-ms-version: 2023-11-03 on all requests and automatically switches to 16 MiB Put Block + Put Block List for backups over 100 MiB. Ensure x-ms-version and x-ms-blob-content-type are listed in Allowed headers.',
        },
      ],
    },
    inputFields: [
      {
        field: 'Storage Account Name',
        example: 'mytasketstorage',
        required: true,
        description: 'Your Azure Storage Account name only (not the full URL)',
      },
      {
        field: 'SAS Token',
        example: 'sp=rwcl&st=...&se=...&spr=https&sv=...&sr=c&sig=...',
        required: true,
        description: 'Container SAS (or Account SAS) query string (with or without leading ?)',
      },
      {
        field: 'Container Name',
        example: 'tasket-backups',
        required: true,
        description: 'Your private container name (backups are stored under backups/)',
        copyable: true,
      },
      {
        field: 'Backup Format',
        example: 'Compressed JSON (.json.gz) - Recommended',
        required: true,
        description: 'Defaults to gzip; uncompressed JSON (.json) is also supported',
      },
    ],
    testAndFirstBackup: {
      steps: [
        'Enter the fields above and click "Test Connection" to confirm access.',
        'Click "Save", then click "Run Backup" and verify a .json.gz file appears under backups/ in your container.',
      ],
    },
    securityNotes: [
      'Use a scoped SAS token (r/w/c/l only) with a reasonable expiration date instead of Storage Account keys.',
      'Keep the container Private and enforce "HTTPS only" on both the Storage Account and SAS token.',
      'Restrict CORS Allowed origins to your actual Tasket origin rather than "*".',
      'Treat the SAS token like a password — never share it with third parties or paste it into public logs.',
    ],
    troubleshooting: [
      {
        symptom: 'HTTP 403 AuthenticationFailed / AuthorizationPermissionMismatch',
        cause: 'SAS token expired, missing one of r/w/c/l permissions or Container/Object resource types, or clock skew.',
        solution: 'Confirm SAS expiry and permissions (Read, Write, Create, List), regenerate if needed, and update your Tasket config.',
      },
      {
        symptom: 'CORS error during connection test or upload',
        cause: 'Blob service CORS not configured or missing x-ms-version / x-ms-blob-type / x-ms-blob-content-type / content-type in Allowed headers.',
        solution: 'Configure Blob service CORS with your exact origin, methods GET, PUT, OPTIONS, and all 4 required headers.',
      },
      {
        symptom: 'Large backup (> 100 MiB) fails on Put Block List commit',
        cause: 'SAS lacks Create (c) or Write (w) permission, or CORS blocks x-ms-blob-content-type.',
        solution: 'Ensure SAS has r, w, c, l permissions and CORS Allowed headers includes x-ms-blob-content-type.',
      },
    ],
    officialDocs: [
      { label: 'Azure Blob Storage: Portal Quickstart', url: 'https://learn.microsoft.com/azure/storage/blobs/storage-quickstart-blobs-portal' },
      { label: 'Azure Storage: Shared Access Signatures (SAS) Overview', url: 'https://learn.microsoft.com/azure/storage/common/storage-sas-overview' },
      { label: 'Azure Storage: Cross-Origin Resource Sharing (CORS)', url: 'https://learn.microsoft.com/rest/api/storageservices/cross-origin-resource-sharing--cors--support-for-the-azure-storage-services' },
    ],
  },
}

export interface ManualUiLabels {
  selectS3Service: string
  unsupported: string
  copy: string
  copied: string
  currentOrigin: string
  originHint: string
  originFallbackNote: string
  required: string
  optional: string
  cause: string
  solution: string
  sections: {
    prerequisites: string
    storageCreation: string
    credentials: string
    additionalConfig: string
    inputFields: string
    testAndFirstBackup: string
    securityNotes: string
    troubleshooting: string
    officialDocs: string
  }
}

export const MANUAL_UI_LABELS: Record<ManualLocale, ManualUiLabels> = {
  ja: {
    selectS3Service: 'S3互換サービスを選択',
    unsupported: 'この設定形式は現在サポートされていません',
    copy: 'コピー',
    copied: 'コピーしました',
    currentOrigin: '現在のTasketオリジン',
    originHint: 'CORS設定の許可オリジンに以下を指定してください',
    originFallbackNote: '本番環境の CORS 設定時は、実際に Tasket を公開している HTTPS オリジンへ置き換えてください。',
    required: '必須',
    optional: '任意',
    cause: '原因:',
    solution: '対処:',
    sections: {
      prerequisites: '必要な準備',
      storageCreation: 'ストレージの作成',
      credentials: '認証情報の取得',
      additionalConfig: 'CORS等の必要な追加設定',
      inputFields: 'Tasket設定画面への入力値一覧',
      testAndFirstBackup: '接続テストと初回バックアップ',
      securityNotes: 'セキュリティ上の注意事項',
      troubleshooting: 'トラブルシューティング',
      officialDocs: '公式ドキュメント',
    },
  },
  en: {
    selectS3Service: 'Select S3-compatible service',
    unsupported: 'This configuration type is not currently supported',
    copy: 'Copy',
    copied: 'Copied',
    currentOrigin: 'Current Tasket Origin',
    originHint: 'Use this origin in your storage CORS Allowed Origins setting',
    originFallbackNote: 'Replace with your actual HTTPS deployment origin when configuring production CORS.',
    required: 'Required',
    optional: 'Optional',
    cause: 'Cause:',
    solution: 'Fix:',
    sections: {
      prerequisites: 'Prerequisites',
      storageCreation: 'Create Storage',
      credentials: 'Obtain Credentials',
      additionalConfig: 'CORS & Additional Configuration',
      inputFields: 'Tasket Configuration Fields',
      testAndFirstBackup: 'Connection Test & First Backup',
      securityNotes: 'Security Considerations',
      troubleshooting: 'Troubleshooting',
      officialDocs: 'Official Documentation',
    },
  },
}

export function getServiceManual(serviceId: ManualServiceId, locale: ManualLocale): ServiceManual {
  return locale === 'en' ? EN_MANUALS[serviceId] : JA_MANUALS[serviceId]
}

export function getSharedBackupSpecGuide(locale: ManualLocale): SharedBackupSpecGuide {
  return locale === 'en' ? SHARED_BACKUP_SPEC_GUIDE.en : SHARED_BACKUP_SPEC_GUIDE.ja
}

export function getManualUiLabels(locale: ManualLocale): ManualUiLabels {
  return locale === 'en' ? MANUAL_UI_LABELS.en : MANUAL_UI_LABELS.ja
}
