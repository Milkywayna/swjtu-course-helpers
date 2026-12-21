# “请求错误”排查记录

日期：2026-10-23。当前页面：`coursePlayer?periodId=23`，实验室生物安全与防护，第 5 节。

## 已确认

- 当前媒体 `currentTime=duration=617.133333`、`ended=true`、`readyState=4`、`error=null`。现场属于视频结束后出现平台错误提示，不是播放器未加载。
- 脚本面板已停止，显示“平台标记完成 3/6 · 本次播完 1 节”。此目录数据未刷新，不能作为此次服务器是否保存成功的结论。
- 当前页面加载的 `chingo.bd8b9130.js` 中，`emitAjax` 将业务错误和非成功 HTTP 响应传给 `R`；`R` 使用响应的 `e.message` 显示“系统提示”。网络层 `XMLHttpRequest.onerror` 的固定提示是“您的网络不佳，请检查网络连接设置！”，解析失败提示是“返回数据格式不正确！”。因此当前“请求错误”指向接口响应中的 message，不能单凭弹窗确定 HTTP 状态或业务错误码。
- 用户截图中的 `net::ERR_BLOCKED_BY_CLIENT` 对应阿里云 `/logstores/newplayer/track`。已读取当前播放器公开 JS，确认该地址配置在 `logReportTo`，属于播放器日志上报地址，和学校学习进度接口不同。该拦截是否间接影响学习没有证据，不能据此判定弹窗根因，也不能确定是哪一个扩展实施拦截。
- 用户已打开 Network，但历史列表为空；无法追溯本次请求的响应内容。工具读取的 console 日志也没有响应 code、message。

## 需要验证的线索

平台 `chunk-278ff10c.a3379c9f.js` 的调用链为：

1. Aliplayer 的 `playing` 事件调用 500 ms 防抖的 `onPlay`。
2. `onPlay` 仅在已有学习记录、同一课时且存在 20 秒内的暂停时间时复用会话；其他情况再次执行 `startStudy(periodId)`。
3. `startStudy` 请求 `/api/video_study/<periodId>`，成功后覆盖当前 `stauyData`。
4. 当前 console 在 1126.8 秒和 617.133333 秒两节视频中均出现两次时长日志，先伴随 `null`，后伴随 `Object`。时长日志位于 `onPlay` 创建学习会话的分支，支持“重复触发会话创建流程”的判断；尚无网络记录确认每次请求结果。
5. 跳转进度或缓冲结束可能再次触发 `playing`，是待验证的触发条件。重复会话是否导致服务端拒绝上报尚未证实。
6. `ended` 同时调用 `/api/video_study_upload/<studyId>` 和 `/api/update_video_process/<studyId>`。切课也会再次调用；网站清除定时器后没有将句柄置空。脚本结束后等待 2.5 秒，但这不是请求完成确认。重复或交错上报是另一待验证因素。

## 尚缺的证据

一次受控复现中的请求时间顺序、HTTP 状态及响应 code/message，重点检查 `video_study`、`video_study_upload`、`update_video_process`。业务错误也可能通过 HTTP 200 返回，不能只看红色失败行。

本次只读排查，未刷新、切课或重试提交，未修改脚本。

## 来源

- 当前页面 DOM、媒体状态、console，以及用户提供的 DevTools 截图。
- https://lses.swjtu.edu.cn/lab-study-front/js/chingo.bd8b9130.js
- https://lses.swjtu.edu.cn/lab-study-front/js/chunk-278ff10c.a3379c9f.js
- https://lses.swjtu.edu.cn/lab-study-front/static/aliplayer/aliplayer-min.js
- 本地 `lses-autoplay.user.js`。
