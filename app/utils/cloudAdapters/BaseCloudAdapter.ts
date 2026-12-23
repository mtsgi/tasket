/**
 * クラウドストレージアダプターの基底クラス
 * 各クラウドプロバイダーの実装はこのクラスを継承し、
 * バックアップデータのJSON化・圧縮・解凍・パースは共通コーデックへ分離してバイナリ転送に専念する。
 */
import type { CloudDownloadResult, CloudTransferOptions, CloudUploadPayload } from '~/types/cloudBackup'

export abstract class BaseCloudAdapter {
  /**
   * バイナリバックアップをアップロード
   * @param payload - アップロードするバイナリペイロード（Blob、ファイル名、Content-Type、サイズ）
   * @param options - 進捗・キャンセルオプション
   * @returns アップロード先のリモートパス
   */
  abstract upload(payload: CloudUploadPayload, options?: CloudTransferOptions): Promise<string>

  /**
   * バックアップをストリームとしてダウンロード
   * @param path - ダウンロード元のリモートパス
   * @param options - 進捗・キャンセルオプション
   * @returns ストリームとメタデータ（サイズ上限監視・マジックバイト判別は呼び出し側で実施）
   */
  abstract download(path: string, options?: CloudTransferOptions): Promise<CloudDownloadResult>

  /**
   * バックアップファイルのリストを取得（旧 .json および新 .json.gz の双方を対象とする）
   * @returns バックアップファイルのリスト
   */
  abstract list(): Promise<Array<{ path: string, size: number, lastModified: Date }>>

  /**
   * 接続テスト
   * @returns 接続が成功したかどうか
   */
  abstract testConnection(): Promise<boolean>
}
