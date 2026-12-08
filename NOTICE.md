# 第三方来源与许可说明

本项目在设计与交互上参考了开源项目 **Octy-10/xmas**（MIT License），
其中的「短 ID 分享链接 + 过期即焚」「收礼人本地落库」「片头点击解锁音频」
等思路被重新实现，没有整页搬运其 14MB 的 WebGL 版本。

```
MIT License

Copyright (c) 2026 十月

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 其他第三方资源

| 资源 | 用途 | 许可 |
| --- | --- | --- |
| [MediaPipe Tasks Vision](https://developers.google.com/mediapipe) 的 `hand_landmarker.task` 模型 | 手势关键点识别（Python 侧调用） | Apache License 2.0 |
| [qrcode](https://github.com/lincolnloop/python-qrcode) | 服务端画分享二维码 | BSD |
| cloudflared（可选，运行时自动下载） | 手机扫码用的临时 https 隧道 | Apache License 2.0 |
| [Great Vibes](https://fonts.google.com/specimen/Great+Vibes)（经 Fontsource 取得，内嵌为 base64） | 收礼页/制作台的标题英文 | SIL Open Font License 1.1 |
| [Playfair Display](https://fonts.google.com/specimen/Playfair+Display)（经 Fontsource 取得，内嵌为 base64） | 小字与制作台标签 | SIL Open Font License 1.1 |

## 背景音乐

`static/audio/` 下的七首曲子是用于个人作业演示的素材，版权归各自作者所有，
**请勿再分发或商用**。仓库公开时建议把该目录换成可自由使用的音乐，
（如 Kevin MacLeod 的 CC-BY 曲目或八音盒音源），或按 `.gitignore` 里
的说明只保留一两首。

## 字体

页面标题使用系统手写体（Windows 上是 Segoe Script / 楷体），不打包字体文件，
因此不存在字体分发许可问题；换到没有这些字体的系统会回退到系统默认手写字体。
