"""本地 HTTPS：手机浏览器只有在 https（安全上下文）里才允许用摄像头。

做法：第一次启动时用 cryptography 生成一张自签证书（带本机 IP 的 SAN），
存在 data/cert/ 里复用。手机打开时会出现一次"不安全"提示，点继续即可，
之后 getUserMedia 就能用。
"""

from __future__ import annotations

import datetime as dt
import ipaddress
import socket
from pathlib import Path

CERT_DIR = Path(__file__).resolve().parent.parent / "data" / "cert"
CERT_FILE = CERT_DIR / "cert.pem"
KEY_FILE = CERT_DIR / "key.pem"


def _lan_ip() -> str:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except OSError:
        return "127.0.0.1"


def ensure_cert() -> tuple[Path, Path]:
    """生成（或复用）自签证书，返回 (cert, key) 路径。"""
    if CERT_FILE.exists() and KEY_FILE.exists():
        return CERT_FILE, KEY_FILE

    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError("没装 cryptography：pip install cryptography") from exc

    CERT_DIR.mkdir(parents=True, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "christmas-tree.local")])
    san = [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    ip = _lan_ip()
    try:
        san.append(x509.IPAddress(ipaddress.ip_address(ip)))
    except ValueError:
        pass

    now = dt.datetime.now(dt.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=365))
        .add_extension(x509.SubjectAlternativeName(san), critical=False)
        .sign(key, hashes.SHA256())
    )

    KEY_FILE.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    CERT_FILE.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    return CERT_FILE, KEY_FILE


def context():
    """给 Flask 用的 ssl_context。"""
    cert, key = ensure_cert()
    return (str(cert), str(key))

def install_trust() -> str:
    """把自签证书装进「当前用户」的受信任根，浏览器就不再报 NET::ERR_CERT_AUTHORITY_INVALID。

    只影响当前 Windows 用户，不需要管理员。装不上就返回原因，不影响 https 本身。
    """
    import subprocess

    cert, _ = ensure_cert()
    try:
        done = subprocess.run(
            ["certutil", "-user", "-addstore", "Root", str(cert)],
            capture_output=True,
            text=True,
            timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except Exception as exc:  # pragma: no cover
        return f"certutil 调用失败：{exc}"

    out = (done.stdout or "") + (done.stderr or "")
    if done.returncode == 0:
        return "ok"
    if "已存在" in out or "already" in out.lower():
        return "ok"
    return out.strip()[:200] or f"certutil 退出码 {done.returncode}"
