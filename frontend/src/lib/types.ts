export type Word = [number, number, string];

export interface Plan {
  id: string; name: string; price_inr: number; videos: number; max_minutes: number; exports_per_video: number;
  max_height: number; watermark: boolean; accurate_captions: boolean; seats: number; max_clients: number;
  brand_kits: number; white_label: boolean; review_portal: boolean; bulk: boolean; lifetime: boolean; tagline: string;
}
export interface Usage {
  plan: Plan; videos_used: number; videos_total: number; videos_left: number; bonus_videos: number;
  plan_expires_at: string | null; expired: boolean;
}
export interface User { id: string; email: string; name: string; is_admin: boolean; prefs: Record<string, unknown>; ref_code: string; }
export interface WorkspaceLite { id: string; name: string; kind: "personal" | "team"; role: "owner" | "admin" | "editor"; plan: string; white_label: Record<string, string>; }

export interface ClipEdits {
  template?: string; aspect?: string; layout?: "auto" | "track" | "center" | "fit" | "split"; show_hook?: boolean; hook_text?: string;
  captions?: Word[] | null; style?: Record<string, unknown> | null; cuts?: [number, number][]; remove_fillers?: boolean;
  aggressive_fillers?: boolean; remove_silences?: boolean; silence_gap?: number; keywords?: string[]; brand?: boolean;
  progress_bar?: { on: boolean; color: string } | null; cover_in_video?: boolean; caption_lang?: string;
  broll?: BrollItem[]; emoji_on?: boolean; emojis?: { t: number; e: string; word?: string }[];
  dub_lang?: string; dub_on?: boolean;
}
export type ClipStatus = "draft" | "review" | "changes" | "approved" | "scheduled" | "posted";
export interface Clip {
  id: string; project_id: string; start: number; end: number; duration: number; title: string; hook: string; reason: string;
  score: number; hashtags: string[]; caption_text: string; edits: ClipEdits; liked: boolean | null; status: ClipStatus;
  assignee_id: string | null; cover: { url?: string; url_wide?: string; text?: string; t?: number };
  export_status: "none" | "queued" | "rendering" | "done" | "failed" | "outdated"; export_progress: number;
  export_error: string; export_stage: string; export_expires_at: string | null; video_url: string; thumb_url: string;
  preview_status: string; updated_at: string | null; project_title?: string; client_id?: string | null; video_id?: string;
  ai?: ClipAI; stats?: ClipStats; dub?: ClipDub;
}
export interface ClipDub {
  status?: "running" | "done" | "failed"; lang?: string; voice?: string; mode?: "duck" | "replace"; clone?: boolean;
  provider?: string; url?: string; words?: Word[]; lines?: { t: number; src: string; text: string }[]; error?: string;
  stale?: boolean; report?: { t: number; speed: number; overflow: number }[];
}
export interface ClipAI {
  score?: number; hook?: number; standalone?: number; payoff?: number; emotion?: number; share?: number;
  audience?: number; energy?: number; text?: number; tags?: string[]; verdict?: string;
  reframe?: { segments: { t0: number; t1: number; kind: string }[]; seconds: Record<string, number>; people?: number; detector?: string;
    voices?: number; voices_linked?: number; off_camera?: number; speaker_source?: string };
}
export interface ClipStats {
  views?: number; likes?: number; comments?: number; url?: string; platform?: string; source?: string; fetched_at?: string;
}
export interface BrollOption { id: string; url: string; thumb: string; provider: string; credit: string }
export interface BrollItem { t: number; dur: number; query: string; on: boolean; why?: string; pick: BrollOption; options: BrollOption[] }
export interface DirectorSeg { t0: number; t1: number; kind: "crop" | "split" | "fit"; xs?: number[]; faces?: { cx: number; cy: number; w: number; h: number }[] }
export interface Director { key: string; segments: DirectorSeg[]; crop_frac?: number; people?: number; detector?: string }
export interface Project {
  id: string; source_type: "youtube" | "upload"; source_url: string; video_id: string; title: string; channel: string;
  thumbnail_url: string; duration_s: number; language: string; options: Record<string, unknown>;
  status: "queued" | "processing" | "ready" | "failed"; stage: string; progress: number; error: string;
  transcript_source: string; client_id: string | null; brand_kit_id: string | null; created_at: string; clip_count: number;
  source_media_url?: string; clips?: Clip[]; has_repurpose?: boolean; repurpose?: Repurpose;
}
export interface Repurpose {
  status?: "running" | "done" | "failed"; error?: string; chapters?: { t: string; title: string }[]; seo_title?: string;
  seo_description?: string; tags?: string[]; linkedin_post?: string; x_thread?: string[]; blog_outline?: string; quotes?: string[];
}
export interface Template {
  id: string; name: string; font: string; weight: number; size: number; color: string; highlight: string; outline: string;
  outline_w: number; shadow: number; upper: boolean; words: number; pos: number; anim: string; box: boolean; mark?: string; alt?: string;
  box_color?: string; blur?: number; hidden?: boolean;
}
export interface YtPreview {
  video_id: string; title: string; duration_s: number; channel: string; thumbnail_url: string; language?: string;
  has_captions?: boolean | null; max_minutes?: number; error?: string;
}
export interface ClientT { id: string; name: string; color: string; monthly_video_limit: number | null; contact_email: string; review_token: string; videos_this_month: number; }
export interface Kit {
  id: string; client_id: string | null; name: string; logo: { url?: string; key?: string; pos?: string; size?: number; opacity?: number };
  colors: { text?: string; highlight?: string; accent?: string }; font: { family?: string; url?: string }; template: string; aspect: string;
  intro_url: string; outro_url: string; cta: { text?: string }; handles: Record<string, string>; progress_bar: { on?: boolean; color?: string };
}
export interface CommentT { id: string; clip_id: string; author: string; is_client: boolean; t: number | null; text: string; resolved: boolean; created_at: string; }
export interface PostT {
  id: string; clip_id: string; client_id: string | null; platform: string; at: string; caption: string;
  status: "planned" | "reminded" | "posted" | "skipped"; post_url: string;
  auto?: boolean; publish_status?: "" | "queued" | "publishing" | "published" | "failed"; publish_error?: string;
  clip?: { id: string; title: string; thumb_url: string; cover_url: string; video_url: string; duration: number; project_id: string; hashtags: string[] };
}
export interface NotificationT { id: string; kind: string; title: string; body: string; link: string; read: boolean; created_at: string; }
