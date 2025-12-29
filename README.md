# Sora 影片生成（前端 Demo）

這是一個用 **Create React App（TypeScript）** 產生的前端網頁：讓使用者在瀏覽器輸入 **OpenAI API Key** 與 **prompt**，呼叫 OpenAI 的 **Video generation (Sora)** API 生成影片，完成後直接下載 / 播放 MP4。

參考文件：`https://platform.openai.com/docs/guides/video-generation`

## 啟動方式

在專案目錄執行：

```bash
cd video-generator
npm start
```

然後開啟 `http://localhost:3000`

## 功能

- **API Key**：由使用者在前端輸入（不會自動儲存）
- **Prompt**：文字描述想生成的影片
- **Model**：`sora-2` / `sora-2-pro`
- **Size**：例如 `1280x720`
- **Seconds**：例如 `8`
- **生成 / 取消 / 下載 MP4**

## API 呼叫流程（前端直連）

程式會依序呼叫：

- **建立任務**：`POST https://api.openai.com/v1/videos`
- **輪詢狀態**：`GET https://api.openai.com/v1/videos/{video_id}`
- **下載 MP4**：`GET https://api.openai.com/v1/videos/{video_id}/content?variant=video`

## 重要注意事項（務必看）

- **不要把 API Key 放到生產環境的前端**：任何人都能在瀏覽器 DevTools 看到並濫用。
- **可能遇到 CORS**：如果你在 Console 看到 CORS 相關錯誤，代表瀏覽器不允許直接呼叫 OpenAI API，你需要加一層你自己的後端 proxy（例如 Cloudflare Worker / Next.js API Route / Express）來轉呼叫。
