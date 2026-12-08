"""一次性的端到端冒烟测试：上传 3 张图 -> 发布 -> 读分享页与接口。"""
from io import BytesIO
import json
import urllib.request
import uuid

from PIL import Image, ImageDraw

BASE = "http://127.0.0.1:5001"


def post(path, data=None, files=None):
    url = BASE + path
    if files:
        boundary = "----x" + uuid.uuid4().hex
        body = b""
        for name, (fname, content, ctype) in files.items():
            body += (
                f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; '
                f'filename="{fname}"\r\nContent-Type: {ctype}\r\n\r\n'
            ).encode()
            body += content + f"\r\n--{boundary}--\r\n".encode()
        req = urllib.request.Request(url, data=body, headers={
            "Content-Type": f"multipart/form-data; boundary={boundary}"})
    else:
        req = urllib.request.Request(url, data=json.dumps(data).encode(),
                                     headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as res:
        return res.status, json.loads(res.read())


def make_img(color, text):
    img = Image.new("RGB", (900, 1125), color)
    draw = ImageDraw.Draw(img)
    draw.ellipse((150, 250, 750, 850), fill=(255, 255, 255))
    draw.text((60, 60), text, fill=(20, 20, 20))
    buf = BytesIO()
    img.save(buf, format="JPEG", quality=90)
    return buf.getvalue()


def main():
    refs = []
    captions = ["海边那天", "第一次一起做饭", "谢谢你一直都在"]
    colors = [(40, 90, 160), (160, 70, 60), (60, 120, 90)]
    for i, (color, text) in enumerate(zip(colors, ["photo one", "photo two", "photo three"])):
        status, data = post("/api/upload", files={
            "photo": (f"p{i}.jpg", make_img(color, text), "image/jpeg")})
        print("upload", status, data)
        refs.append({"upload": data["upload"], "caption": captions[i]})

    status, gift = post("/api/gifts", {
        "photos": refs,
        "greeting": "圣诞快乐。\n谢谢你今年也这么努力，明年继续一起走。",
        "recipient": "妈妈",
        "theme": "frost",
        "track": "merry-christmas-mr-lawrence",
    })
    print("gift", status, gift)
    with urllib.request.urlopen(BASE + gift["url"], timeout=10) as res:
        print("share page", res.status, len(res.read()))
    with urllib.request.urlopen(BASE + "/api/gifts/" + gift["id"], timeout=10) as res:
        payload = json.loads(res.read())
        print("api gift", res.status, payload["id"], len(payload["photos"]), payload["expires_at"])
    with open(".preview/gid.txt", "w", encoding="utf-8") as fp:
        fp.write(gift["id"])


if __name__ == "__main__":
    main()

