"""URL clean-up shared by saving and sending, so a request behaves the same everywhere."""


def with_default_scheme(url: str) -> str:
    """Like Postman: trim the URL, and give it a scheme if it has none (http for local hosts,
    https otherwise). URLs that start with a {{variable}} are left alone."""
    url = (url or "").strip()
    if not url or "://" in url or url.startswith("{{"):
        return url
    host = url.split("/", 1)[0].split(":", 1)[0].lower()
    local = host in {"localhost", "0.0.0.0"} or host.startswith("127.") or host.startswith("192.168.") or host.startswith("10.")
    return f"{'http' if local else 'https'}://{url}"
