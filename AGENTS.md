# AGENTS.md — 《語音手寫心經》協作與安全規範

## 1. Git 分支隔離規範
- **禁止**直接修改 `main` 分支。
- 所有開發、修補與文件更新皆須先建立獨立分支（例如 `feat/*` 或 `fix/*`）。

## 2. 停等審查（Human-in-the-loop）
- 程式碼修改完成並通過自我檢查清單後，**必須暫停**並輸出變更摘要與關鍵 Diff。
- 僅在收到使用者明確回覆「OK」或「可以」後，才可執行 `git commit` 與 `git push`。

## 3. 資安與資料紅線
- **Firebase 保護**：未經使用者明確指示，禁止修改 `firebase-sync.js` 的權限與驗證邏輯；禁止寫死任何真實 API Key 或私鑰（保留 `YOUR_API_KEY` 等佔位符）。
- **XSS 防護**：全專案禁止使用 `innerHTML`、`outerHTML`、`document.write`、`eval`、`new Function`。凡渲染使用者輸入、迴向語、筆記、語音逐字檔或雲端紀錄，一律使用 `document.createElement` 與 `textContent`。
- **CSP 安全標頭**：`index.html` 的 `Content-Security-Policy` `<meta>` 必須保留並正確放行：
  - `manifest-src 'self'`
  - `script-src 'self' https://www.gstatic.com https://apis.google.com`
  - `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net`
  - `font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net`
  - `connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com`
  - `img-src 'self' data: blob: https://*.googleusercontent.com`
- **本機資料與匯入/匯出驗證**：
  - 寫入 `localStorage` 與匯出/匯入 JSON 的資料，必須維持 `schemaVersion: 2`、`revision`、`updatedAt` 結構。
  - 匯入 JSON 必須驗證檔案大小（`<= 1 MB`）、欄位白名單與型別範圍，拒絕不明欄位。
- **Firestore Security Rules**：
  - `firestore.rules` 必須維持擁有者限定（`request.auth != null && request.auth.uid == uid`），並以 `hasOnly(['sutraId', 'completedAt', 'dedication', 'note', 'durationSec', 'syncedAt'])` 嚴格檢核欄位與長度/範圍。

## 4. 零打包純前端架構
- 本專案為純 ESM 靜態網頁，直接部署至 GitHub Pages，不引入 npm/webpack/vite 打包步驟。
- 每次修改 JS 模組後，確認無語法錯誤且所有相對 import 路徑正確。
