export type Word = [number, number, string];

export interface Plan {
  id: string;
  name: string;
  price_inr: number;
  videos: number;
  max_minutes: number;
  exports_per_video: number;
  max_height: number;
  watermark: boolean;
  accurate_captions: boolean;
  lifetime: boolean;
}

export interface Usage {
  plan: Plan;
  videos_used: number;
  videos_left: number;
  plan_expires_at: string | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  is_admin: boolean;
  prefs: Record<string, unknown>;
}

export interface ClipEdits {
  template?: string;
  aspect?: string;
  layout?: "auto" | "center" | "fit";
  show_hook?: boolean;
  hook_text?: string;
  captions?: Word[] | null;
  style?: Partial<Template> | null;
}

export interface Clip {
  id: string;
  project_id: string;
  start: number;
  end: number;
  duration: number;
  title: string;
  hook: string;
  reason: string;
  score: number;
  hashtags: string[];
  caption_text: string;
  edits: ClipEdits;
  liked: boolean | null;
  export_status: "none" | "queued" | "rendering" | "done" | "failed" | "outdated";
  export_progress: number;
  export_error: string;
  export_stage: string;
  video_url: string;
  thumb_url: string;
  project_title?: string;
}

export interface Project {
  id: string;
  source_type: "youtube" | "upload";
  source_url: string;
  video_id: string;
  title: string;
  channel: string;
  thumbnail_url: string;
  duration_s: number;
  language: string;
  options: Record<string, unknown>;
  status: "queued" | "processing" | "ready" | "failed";
  stage: string;
  progress: number;
  error: string;
  transcript_source: string;
  created_at: string;
  clip_count: number;
  source_media_url?: string;
  clips?: Clip[];
}

export interface Template {
  id: string;
  name: string;
  font: string;
  weight: number;
  size: number;
  color: string;
  highlight: string;
  outline: string;
  outline_w: number;
  shadow: number;
  upper: boolean;
  words: number;
  pos: number;
  anim: string;
  box: boolean;
  box_color?: string;
  blur?: number;
  hidden?: boolean;
}

export interface YtPreview {
  video_id: string;
  title: string;
  duration_s: number;
  channel: string;
  thumbnail_url: string;
  language?: string;
  has_captions?: boolean | null;
  max_minutes?: number;
  error?: string;
}
