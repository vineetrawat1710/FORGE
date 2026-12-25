"""Email through Brevo's transactional API (https://developers.brevo.com/reference/sendtransacemail).

Off until BREVO_API_KEY and EMAIL_FROM are set: then every send is a no-op that returns False, and the app falls
back to links people share themselves (invites) and the in-app bell (monitor alerts).
"""
from __future__ import annotations

import html
import logging

import httpx

from app.core.config import get_settings

logger = logging.getLogger(__name__)

BREVO_URL = "https://api.brevo.com/v3/smtp/email"


def enabled() -> bool:
    s = get_settings()
    return bool(s.brevo_api_key and s.email_from)


async def send_email(to: str, subject: str, html_body: str, text_body: str, *, client: httpx.AsyncClient | None = None) -> bool:
    s = get_settings()
    if not enabled():
        return False
    payload = {
        "sender": {"name": s.email_from_name or "Forge", "email": s.email_from},
        "to": [{"email": to}],
        "subject": subject[:200],
        "htmlContent": html_body,
        "textContent": text_body,
    }
    own = client is None
    client = client or httpx.AsyncClient(timeout=10)
    try:
        r = await client.post(BREVO_URL, json=payload, headers={"api-key": s.brevo_api_key, "accept": "application/json"})
        if r.status_code >= 300:
            logger.warning("Brevo refused an email (%s): %s", r.status_code, r.text[:300])
            return False
        return True
    except httpx.HTTPError:
        logger.warning("Could not reach Brevo", exc_info=True)
        return False
    finally:
        if own:
            await client.aclose()


def _layout(title: str, lines: list[str], button: tuple[str, str] | None, foot: str) -> str:
    """A plain email in Forge's colours: works in every mail app (tables, inline styles). The mark is a PNG the
    site serves (mail apps don't show SVG or CSS shapes)."""
    logo = get_settings().public_url.rstrip("/") + "/forge-mark.png"
    paras = "".join(f'<p style="margin:0 0 12px;font-size:14px;line-height:1.55;color:#303733">{line}</p>' for line in lines)
    cta = (f'<p style="margin:20px 0 8px"><a href="{html.escape(button[1])}" style="display:inline-block;padding:10px 18px;border-radius:6px;'
           f'background:#477255;color:#ffffff;font-size:14px;font-weight:600;text-decoration:none">{html.escape(button[0])}</a></p>'
           f'<p style="margin:0 0 4px;font-size:12px;color:#69716d">Or open this link: <a href="{html.escape(button[1])}" style="color:#477255;word-break:break-all">{html.escape(button[1])}</a></p>') if button else ""
    return (
        '<!doctype html><html><body style="margin:0;padding:24px;background:#f7f8f6;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border:1px solid #d9ded9;border-radius:8px">'
        '<tr><td style="padding:16px 24px;border-bottom:1px solid #d9ded9">'
        '<table role="presentation" cellspacing="0" cellpadding="0"><tr>'
        f'<td style="vertical-align:middle;padding-right:10px"><img src="{html.escape(logo)}" width="28" height="28" alt="Forge" style="display:block;border:0"></td>'
        '<td style="vertical-align:middle;font-size:15px;font-weight:700;letter-spacing:.08em;color:#17201b">FORGE</td>'
        '</tr></table></td></tr>'
        f'<tr><td style="padding:22px 24px"><h1 style="margin:0 0 14px;font-size:18px;color:#17201b">{html.escape(title)}</h1>{paras}{cta}</td></tr>'
        f'<tr><td style="padding:14px 24px;border-top:1px solid #d9ded9;font-size:12px;color:#69716d">{foot}</td></tr>'
        '</table></td></tr></table></body></html>'
    )


async def send_invite(to: str, inviter: str, workspace: str, role: str, link: str) -> bool:
    e = html.escape
    subject = f"{inviter} invited you to {workspace} on Forge"
    body = _layout(
        f"Join {workspace} on Forge",
        [f"<b>{e(inviter)}</b> invited you to the <b>{e(workspace)}</b> workspace as {e(role)}.",
         "You’ll share its collections, environments, runs and monitors with the team."],
        ("Accept the invite", link),
        f"The invite works for 7 days and only for {e(to)}. If you weren’t expecting it, you can ignore this email.",
    )
    text = (f"{inviter} invited you to the {workspace} workspace on Forge as {role}.\n\nAccept the invite: {link}\n\n"
            f"The invite works for 7 days and only for {to}.")
    return await send_email(to, subject, body, text)


async def send_alert(to: str, title: str, body: str | None, workspace: str | None, link: str) -> bool:
    e = html.escape
    lines = [e(body)] if body else []
    if workspace:
        lines.append(f"Workspace: {e(workspace)}")
    html_body = _layout(title, lines, ("Open in Forge", link), "You get this because you’re in the workspace that owns this monitor.")
    text = f"{title}\n\n{body or ''}\n\nOpen in Forge: {link}"
    return await send_email(to, f"Forge · {title}", html_body, text)
