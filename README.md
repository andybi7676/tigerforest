# Tiger Forest

四位室友共用的垃圾與清潔輪值板。所有程式都在這個目錄內。

## 本機試用

用 Node.js 22 跑 `npm run check` 檢查輪值邏輯與登入權限。用 `npm run preview` 啟動靜態網站，開啟 [本機登入頁](http://localhost:8080/)。登入與輪值需要 Firebase 和後端允許本機網址。

## 部署正式站

1. **MongoDB Atlas**：選 Free Cluster。用 **Connect → Drivers** 取得 SRV 連線字串。給應用程式專用資料庫帳號 `tigerforest` 資料庫的讀寫權限。確認 Atlas Network Access 允許後端的出口。Vercel Hobby 使用動態出口 IP，若採用 Atlas 的 Anywhere 規則，請使用獨立的強密碼和限於該資料庫的權限。[Vercel 出口 IP 說明](https://vercel.com/academy/optimize-your-vercel-account/backend-egress)
2. **Firebase Authentication**：建 Spark 專案和 Web App，啟用 Google 登入。在 Authorized domains 加入 GitHub Pages 主機名（例如 `YOUR-NAME.github.io`）。將 Firebase 的公開 Web App 設定貼入 `docs/config.js`。外部 Google 帳號可以完成 Google 登入，但後端只接受 `RESIDENTS_JSON` 裡的已驗證帳號。
3. **Google Apps Script**：將 `mailer/Code.gs` 加到新專案，在 Project Settings 的 Script Properties 加入 `MAILER_SECRET`。部署 Web app，執行身分選擇專案擁有者，存取設定選擇 Anyone。複製正式部署的 `/exec` URL。寄務服務用隨機密鑰驗證後端的每個請求，[個人帳戶每日可寄給 100 位收件人](https://developers.google.com/apps-script/guides/services/quotas)。
4. **Vercel Hobby**：匯入程式庫，Root Directory 設為含有 `package.json` 的目錄。Vercel 部署 Node.js API，網頁由下一步的 GitHub Pages 發佈。依照 `.env.example` 在 Vercel 設定 Production 環境變數。使用正式 GitHub Pages 網址作為 `APP_URL`，用 Apps Script 的正式 URL 作為 `MAILER_URL`。以兩個不同且至少 32 位元組的隨機值設定 `MAILER_SECRET` 和 `CRON_SECRET`。Apps Script 與 Vercel 共用相同的 `MAILER_SECRET`。
5. **GitHub Pages**：將 `tigerforest/` 當作程式庫根目錄，從預設分支的 `/docs` 發佈。若保留在較大程式庫內，可以用 GitHub Actions 上傳 `tigerforest/docs` 作為 Pages artifact。把 Vercel 正式站的根網址填入 `docs/config.js` 的 `apiBase`。[GitHub Pages 發佈來源](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

正式環境的資料庫帳密、寄信密鑰和室友信箱放在 Vercel。專案已忽略 `local/` 和本機環境變數檔。

## 輪值設定

第一次啟用會採用 `RESIDENTS_JSON` 的排列。請給每位室友一個固定 ID，並為至少一位管理員設定已確認的 Google 登入信箱。信箱還沒確認的室友可以先把 `email` 留空，名字照常列入輪值，填入正確信箱後即可登入及接收通知。每項輪值保存接下來三輪份量的班次，四位室友共 12 個班次。首頁顯示前 4 個，其餘可展開。提早完成只結束自己的下一班。室友可以拖曳交換同一輪的班次，輪次跨週接續。

管理員可以拖曳排列整張班表，並修改每位室友下一班的輪次。「重新排序」會依輪次和預設順序重建所選班表，補齊缺少的班次，移除重複及多餘的班次，每位室友保留三個班次。清空紀錄會永久刪除兩項輪值的操作與寄信紀錄、待寄及重試資料，保留目前班次的輪次與順序。已寄出的信件會獨立記錄，清空紀錄會移除記錄，信件本身仍留在收件匣。

登記完成後，系統先保存輪值和操作紀錄，再寄信給實際接班人，信件會寫明輪次。若接班人尚未設定信箱，操作紀錄會顯示這個狀態。寄送失敗每天會重試一次，該班次已經換人時會取消原通知。個別通知最多保留七天的重試機會。Apps Script 以操作 ID 去除重複的成功請求。若 Gmail 已接收信件且 Apps Script 在保存寄送紀錄前中斷，重試仍可能多寄一次，不會推進輪值。

## 驗收

正式設定完成後，用允許和未允許的 Google 帳號各測一次登入。以四位室友同意使用的測試信箱，測一次目前班次和一次提早完成，確認接班人收到含輪次的通知、另一種輪值維持自己的進度。用管理員帳號編輯班表，確認展開後的順序和每位室友的輪次正確。
