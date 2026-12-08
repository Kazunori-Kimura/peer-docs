# peer-docs

## ディレクトリ構成

- `index.html`: UI構造（モード切替、SDP入出力、QR、送受信パネル、通知、免責事項）
- `style.css`: レスポンシブなスタイル定義
- `app.js`: WebRTC接続、SDP圧縮/復元、QR生成/読み取り、ファイル送受信処理

## CDNライブラリ選定

- `qrcodejs`（生成）: 軽量で依存が少なく、静的ホスティングで扱いやすい
- `jsQR`（読み取り）: `getUserMedia` と組み合わせて動作し、カメラストリームを明示的に `track.stop()` で停止しやすい

どちらもビルド不要のバニラ JS 構成で GitHub Pages にそのまま配置できます。
