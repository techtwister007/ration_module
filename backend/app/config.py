"""Central configuration. Every provider choice is an env var, so swapping
vendors never needs a code change."""
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


def _csv(v: str) -> list[str]:
    return [x.strip() for x in v.split(",") if x.strip()]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "ClipKaro"
    env: str = "dev"
    secret_key: str = "change-me-in-production"
    public_base_url: str = "http://localhost:8000"
    cors_origins: str = "http://localhost:5173"

    database_url: str = "sqlite:///./data/app.db"
    data_dir: Path = Path("./data")
    fonts_dir: Path = Path(__file__).resolve().parent.parent / "fonts"

    # ---- provider chains (comma separated, tried in order) ----
    metadata_providers: str = "youtube_api,ytdlp"
    caption_providers: str = "ytdlp"
    video_sources: str = "ytdlp"          # ytdlp, sieve, mock
    transcribers: str = "groq"            # groq, sarvam, mock
    clip_pickers: str = "llm,heuristic"   # llm, heuristic
    face_detectors: str = "yunet,mediapipe,haar"  # reframing; first one that loads wins
    diarizers: str = "pyannote,local"     # who speaks when; pyannote only if installed + HF_TOKEN
    broll_providers: str = "pexels"       # pexels, mock
    tts_providers: str = "sarvam,elevenlabs,openai,edge"  # dubbing voices, first that speaks the language

    # ---- credentials (all optional; missing key => provider skipped) ----
    youtube_api_key: str = ""
    groq_api_key: str = ""
    sieve_api_key: str = ""
    sarvam_api_key: str = ""
    pexels_api_key: str = ""              # free stock b-roll (pexels.com/api)
    elevenlabs_api_key: str = ""          # dubbing: most natural voices + voice cloning
    openai_tts_key: str = ""              # dubbing: any OpenAI-compatible /audio/speech
    openai_tts_url: str = "https://api.openai.com/v1"
    openai_tts_model: str = "gpt-4o-mini-tts"

    # LLM via any OpenAI-compatible endpoint (Groq, OpenAI, Gemini, OpenRouter...)
    llm_base_url: str = "https://api.groq.com/openai/v1"
    llm_api_key: str = ""                 # falls back to groq_api_key
    llm_model: str = "openai/gpt-oss-120b,openai/gpt-oss-20b"  # tried in order
    groq_stt_model: str = "whisper-large-v3-turbo,whisper-large-v3"  # tried in order

    # yt-dlp tuning
    ytdlp_proxy: str = ""                 # e.g. http://user:pass@host:port (optional)
    ytdlp_cookies_file: str = ""
    ytdlp_js_runtimes: str = "deno,node"  # needs one of these installed (Docker image ships deno)

    # ---- business rules ----
    trial_videos: int = 2
    trial_max_minutes: int = 30
    trial_exports_per_video: int = 3
    trial_captions_only: bool = False     # True = trial users can't trigger speech-to-text
    trial_daily_budget_usd: float = 3.0   # global kill switch for free usage
    section_padding_s: float = 5.0
    max_upload_mb: int = 2048
    signups_per_ip_per_day: int = 5       # basic free-trial abuse guard

    # retention (days) — keeps disk usage and storage bills flat
    section_retention_days: int = 3
    upload_retention_days: int = 14
    export_retention_days: int = 30

    # payments
    payment_provider: str = "manual"      # manual | razorpay
    razorpay_key_id: str = ""
    razorpay_key_secret: str = ""

    google_client_id: str = ""            # enables "Continue with Google"
    google_client_secret: str = ""        # + YouTube auto-posting (OAuth)

    # auto-posting: each platform's developer app (all optional)
    meta_app_id: str = ""                 # Instagram Reels + Facebook Page videos
    meta_app_secret: str = ""
    tiktok_client_key: str = ""
    tiktok_client_secret: str = ""
    linkedin_client_id: str = ""
    linkedin_client_secret: str = ""
    x_client_id: str = ""
    x_client_secret: str = ""
    postiz_url: str = ""                  # self-hosted Postiz public API, e.g. https://postiz.me.com/api/public/v1

    # email (Resend — free tier 3k/month). Empty key = emails are logged (dev)
    resend_api_key: str = ""
    email_from: str = "ClipKaro <noreply@clipkaro.app>"
    support_email: str = "support@clipkaro.app"

    # business details for legal pages + GST invoices
    company_name: str = "ClipKaro"
    company_address: str = "India"
    company_gstin: str = ""
    gst_percent: float = 18.0

    # web push (VAPID) — generated automatically into DATA_DIR if empty
    vapid_public_key: str = ""
    vapid_private_key: str = ""

    referral_bonus_videos: int = 1
    admin_emails: str = ""                # comma separated; these accounts get the admin dashboard

    worker_inline: bool = True            # run job worker thread inside the API process

    @property
    def cors_list(self) -> list[str]:
        return _csv(self.cors_origins)

    def chain(self, name: str) -> list[str]:
        """Provider chain / model list. Owner-console overrides (settings 'providers') win."""
        try:
            from . import store

            over = store.get("providers", {}).get(name)
        except Exception:
            over = None
        return _csv(over if over else getattr(self, name))

    @property
    def effective_llm_key(self) -> str:
        return self.llm_api_key or self.groq_api_key


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.data_dir.mkdir(parents=True, exist_ok=True)
    return s
