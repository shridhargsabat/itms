import uvicorn

from itms.app import configure_logging, create_app
from itms.settings import Settings

configure_logging()
settings = Settings.from_env()
uvicorn.run(create_app(settings), host="0.0.0.0", port=settings.port,
            workers=1,             # limiter and tier cache are process-local
            proxy_headers=False,   # auth_ctx does its own trusted-proxy walk
            access_log=False, server_header=False, log_config=None,
            timeout_keep_alive=75, timeout_graceful_shutdown=8)
