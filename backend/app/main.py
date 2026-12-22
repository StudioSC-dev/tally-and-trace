from fastapi import FastAPI, Response, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text
from app.core import conditional, idempotency, openapi_nulls
from app.core.config import settings
from app.core.forwarded_proto import ForwardedProtoMiddleware
from app.core.database import SessionLocal
from app.routers import api_router
from app.core.seed import seed_database
from app.core.tags import backfill_household_tags
from app.core.observability import init_sentry
from app import mcp_server
from contextlib import asynccontextmanager
import logging
import sys

# Configure logging - must be done before uvicorn starts
# Use force=True to override any existing configuration
logging.basicConfig(
    level=logging.INFO,  # Always use INFO so we can see our logs
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S',
    force=True,  # Override uvicorn's default logging
    handlers=[
        logging.StreamHandler(sys.stdout)  # Explicitly use stdout
    ]
)

# Set specific loggers to INFO level for better debugging
logging.getLogger("app").setLevel(logging.INFO)
logging.getLogger("app.services.email").setLevel(logging.INFO)
logging.getLogger("app.routers.auth").setLevel(logging.INFO)
logging.getLogger("app.routers").setLevel(logging.INFO)

# Reduce noise from uvicorn access logs
logging.getLogger("uvicorn.access").setLevel(logging.WARNING)

logger = logging.getLogger(__name__)
logger.info(f"Starting {settings.PROJECT_NAME} v{settings.VERSION} in {settings.ENVIRONMENT} mode")
logger.info("Logging configured successfully.")

# Must run before the FastAPI app is constructed so the ASGI middleware Sentry
# installs wraps every route, including anything added below.
init_sentry()


def _backfill_household_tags():
    """Household tag for users an older release registered after the migration."""
    db = SessionLocal()
    try:
        made = backfill_household_tags(db)
        if made:
            logger.info("Created %s missing Household tag(s)", made)
    except Exception:
        db.rollback()
        logger.exception("Household tag backfill failed")
    finally:
        db.close()


def _run_startup():
    """Seed initial data on startup.

    The database SCHEMA is owned by Alembic. Migrations run at build time in
    production via render.yaml (`alembic upgrade head`), and must be run locally
    with `alembic upgrade head` before starting the app. This hook only seeds
    the demo user (a no-op unless the demo shape version changed; see
    app/core/seed.py).

    The old raw-SQL DDL block that used to live here was removed: it duplicated
    the migrations and was proven incomplete (it never created
    `users.onboarding_completed`, added only by migration 8be3628d). Alembic is
    the single source of truth for schema — see HANDOVER.md.
    """
    logger.info("Application startup - seeding database (schema managed by Alembic)")
    seed_database()
    _backfill_household_tags()
    logger.info("Database seeding completed")


mcp_gateway = mcp_server.McpGateway()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Run startup seeding (replaces the deprecated on_event hook).

    FastAPI does not run a mounted app's own lifespan, so the MCP session manager
    is started and stopped here. Each run builds a fresh one (STU-918).
    """
    _run_startup()
    async with mcp_gateway.run():
        yield


app = FastAPI(
    title=settings.PROJECT_NAME,
    version=settings.VERSION,
    description=settings.DESCRIPTION,
    openapi_url=f"{settings.API_V1_STR}/openapi.json",
    lifespan=lifespan,
)

# Set up CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.BACKEND_CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # What a Mark paid recorded (routers/budget_entries.py ``materialize``).
    expose_headers=[
        "X-Occurrence-Outcome",
        "X-Occurrence-Recorded",
        "X-Occurrences-Skipped-Count",
        "X-Occurrences-Skipped",
        # Conditional GETs (core/conditional.py). The browser's cache sends
        # If-None-Match itself; allow_headers already admits it.
        "ETag",
    ],
)

# Uploads are never served as static files: a receipt is fetched from
# GET /api/v1/transactions/{id}/receipt, behind the record access rules
# (see app/core/attachments.py).

# Include API router
app.include_router(api_router, prefix=settings.API_V1_STR)
idempotency.install(app)
conditional.install(app)
mcp_server.install(app, mcp_gateway)
# What /openapi.json and /docs publish; validation and replies are untouched (STU-968).
openapi_nulls.install(app)

# The scheme from X-Forwarded-Proto when Uvicorn runs with --no-proxy-headers
# (app/core/forwarded_proto.py). Added last so it is the outermost middleware and
# everything inside, redirects included, sees the restored scheme.
app.add_middleware(ForwardedProtoMiddleware)


@app.get("/")
async def root():
    return {"message": "Welcome to Tally & Trace API"}


# HEAD is explicit: FastAPI's APIRoute, unlike Starlette's Route, does not add
# HEAD alongside GET, and uptime monitors probe with HEAD by default.
#
# The `SELECT 1` is deliberate and load-bearing beyond liveness: Supabase pauses
# a free-tier project after ~7 days with no activity, and this endpoint is the
# only thing that runs on a schedule. Without a query it reported "healthy"
# while generating zero database activity, so Render stayed warm and Supabase
# could pause underneath it — two clocks, only one being wound.
#
# `def`, not `async def`: SQLAlchemy here is sync, so an `async` handler would
# block the event loop for the round-trip. FastAPI runs sync handlers in a
# threadpool.
#
# The session is opened inline rather than via `Depends(get_db)` because a
# dependency that cannot connect raises before the handler runs, which would
# surface as an opaque 500 instead of the explicit signal below.
# One handler for both methods. FastAPI gives a route one operation id for all its
# methods, so the two stacked decorators describe GET and HEAD each with its own id
# (STU-967) and are never reached: the route below them is matched first.
@app.get("/health", operation_id="health_check_health_get")
@app.head("/health", operation_id="health_check_health_head")
@app.api_route("/health", methods=["GET", "HEAD"], include_in_schema=False)
def health_check(response: Response):
    try:
        db = SessionLocal()
        try:
            db.execute(text("SELECT 1"))
        finally:
            db.close()
    except Exception:
        # 503 so a HEAD probe — which discards the body — still carries the
        # signal. Safe today because render.yaml sets no `healthCheckPath`, so
        # nothing restarts the container on this status; it reaches the uptime
        # monitor only. Adding a health check to render.yaml later would turn a
        # database outage into a restart loop, which would not fix anything.
        logger.warning("Health check database probe failed", exc_info=True)
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"status": "degraded", "database": "unavailable"}

    return {"status": "healthy", "database": "ok"}
