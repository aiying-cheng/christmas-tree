# 部署到 PythonAnywhere（免费、稳定 https 地址）

为什么是 PythonAnywhere：它给**真实证书的 https 域名**（手机能开摄像头 → 手势可用），
免费账号有 512MB 磁盘（本项目 56MB 够用），可以写文件（礼物 json 和上传的照片能存下来），
而且**不需要 GitHub**（这台机器上 GitHub 不通），网页上传 zip 就行。

## 0. 先在本机打包

```powershell
cd E:\AI\Python项目设计\christmas_tree
.venv\Scripts\python.exe scripts\make_deploy_zip.py
```

产物：`dist\xmas_deploy.zip`（56MB，已排除 `.venv`、截图、私人礼物、自签证书）。

## 最快路径（只需人工点三处）

注册 → 建 Web App（Manual configuration / Python 3.10）→ 在 Bash console 里跑一条命令：

```bash
bash ~/christmas_tree/deploy/pa_setup.sh
```

这个脚本会自己建 venv、装依赖、建 data 目录、把 WSGI 文件写好，最后打印还需要在界面上点的两处
（Virtualenv 路径、Static files 映射）。下面的分步说明是它的展开版，出问题时对照着看。

## 1. 注册并上传

1. 打开 <https://www.pythonanywhere.com/registration/register/beginner/> 注册免费账号（选 Beginner，**用户名会成为网址**）
2. 登录后点顶部 **Files** → 进入 `/home/<用户名>/` → 点 **Upload a file** → 选 `dist\xmas_deploy.zip`
3. 回到 Files，点 zip 右边的 **Open Bash console here**，执行：

```bash
unzip -o xmas_deploy.zip
cd christmas_tree
python3 -m venv venv
source venv/bin/activate
pip install -r requirements.txt
```

> 免费账号装 Flask + Pillow 大约 1~2 分钟。`qrcode` 很小，一起装。

## 2. 建 Web App

1. 顶部 **Web** → **Add a new web app** → **Manual configuration** → **Python 3.10**
2. 建好后，在 Web 页面里设置三处：

**Source code**：`/home/<用户名>/christmas_tree`

**Virtualenv**：`/home/<用户名>/christmas_tree/venv`

**Static files**（让它直接由 nginx 发，省 CPU）：

| URL | Directory |
| --- | --- |
| `/static/` | `/home/<用户名>/christmas_tree/static/` |

**WSGI configuration file**：点进去，**整个文件替换**成：

```python
import sys

path = "/home/<用户名>/christmas_tree"
if path not in sys.path:
    sys.path.insert(0, path)

from app import create_app

application = create_app()
```

（把 `<用户名>` 换成你的注册名。`create_app()` 会自动准备好 `data/gifts` 目录。）

## 3. 打开

点 Web 页面上的 **Reload**，然后访问：

```
https://<用户名>.pythonanywhere.com
```

首次给个 30 秒预热，之后正常。

## 4. 部署后要验证的四件事

1. 制作台上传一张照片 → 生成链接 → 在**手机上**打开，照片、音乐、四种形态都正常
2. 手机上点「手势控制」→ 允许摄像头（https 才有这个权限）→ 挥手切形态、捏合缩放
3. 手机上放一会儿，确认音乐没断（免费账号带宽有限，46MB 音频可能要缓冲几秒）
4. 拆礼物 → 照片飞到树上 → 全部拆完出祝福卡

## 常见问题

**页面 500**：看 Web 页面的 **Error log**，多数是 `ModuleNotFoundError` —— 检查 Virtualenv 路径有没有填。

**CSS/JS 404**：Static files 那一栏没配，或者路径少了结尾的 `/`。

**上传照片 413**：`MAX_CONTENT_LENGTH` 是 64MB，正常不会触发；如果真遇到，是免费账号的
请求体上限，压缩图片再传。

**手势加载慢**：浏览器端要用 jsdelivr 拉 MediaPipe 的 wasm（约 10MB，模型 7.8MB 走我们的
`/static/models/`）。手机第一次打开会等几秒，之后有缓存。

**免费账号会被暂停**：连续 3 个月不登录会冻结，演示前后记得登录一下。

## 想换别的平台

- **Render / Railway / Fly.io**：都能跑，但它们通常要求先推到 GitHub（这台机器 GitHub 不通），
  或者用 CLI 部署；免费实例会休眠，首次访问要等十几秒。
- **自建服务器/家里 NAS**：`python app.py --port 80`，前面套个 Nginx + 正式证书即可，
  这一步可以完全复用现在的代码。
