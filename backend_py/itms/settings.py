import os
from dataclasses import dataclass, field


def _nonblank(name: str, default: str) -> str:
    return os.environ.get(name, "").strip() or default


@dataclass(frozen=True)
class Settings:
    database_url: str = field(repr=False)
    port: int = 8080
    upload_dir: str = "/app/uploads"
    migrations_dir: str = "../backend_py/migrations"
    trusted_proxies: str = ""
    demo_login_enabled: bool = False
    demo_login_email: str = "demo@itms.local"
    intake_token: str = field(default="", repr=False)
    intake_sender_allowlist: str = ""
    opencode_api_key: str = field(default="", repr=False)
    llm_endpoint: str = "https://opencode.ai/zen/go/v1/chat/completions"
    llm_model: str = "mimo-v2.6-flash"
    google_auth_url: str = "https://accounts.google.com/o/oauth2/v2/auth"
    google_token_url: str = "https://oauth2.googleapis.com/token"
    google_userinfo_url: str = "https://www.googleapis.com/oauth2/v3/userinfo"

    @classmethod
    def from_env(cls) -> "Settings":
        e = os.environ
        return cls(
            database_url=e["DATABASE_URL"],
            port=int(e.get("PORT", "8080")),
            upload_dir=e.get("UPLOAD_DIR", cls.upload_dir),
            migrations_dir=e.get("MIGRATIONS_DIR", cls.migrations_dir),
            trusted_proxies=e.get("TRUSTED_PROXIES", ""),
            demo_login_enabled=e.get("DEMO_LOGIN_ENABLED") == "true",  # exact match, deny by default
            demo_login_email=e.get("DEMO_LOGIN_EMAIL", cls.demo_login_email).lower(),
            intake_token=e.get("INTAKE_TOKEN", ""),
            intake_sender_allowlist=e.get("INTAKE_SENDER_ALLOWLIST", ""),
            opencode_api_key=e.get("OPENCODE_GO_API_KEY", ""),
            llm_endpoint=_nonblank("LLM_ENDPOINT", cls.llm_endpoint),
            llm_model=_nonblank("LLM_MODEL", cls.llm_model),
            google_auth_url=e.get("GOOGLE_OAUTH_AUTH_URL", cls.google_auth_url),
            google_token_url=e.get("GOOGLE_OAUTH_TOKEN_URL", cls.google_token_url),
            google_userinfo_url=e.get("GOOGLE_OAUTH_USERINFO_URL", cls.google_userinfo_url),
        )
