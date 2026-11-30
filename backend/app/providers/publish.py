"""Auto-posting adapters. Each platform: OAuth connect -> tokens -> publish(video, caption).

Every adapter needs that platform's developer app (client id/secret in .env). Public posting on
YouTube, TikTok and Instagram additionally requires the platform's app review/audit; until then
YouTube/TikTok uploads from unverified apps are private. Postiz (self-hosted or cloud) is an
alternative: connect accounts once in Postiz, paste its API key here, and ClipKaro posts through it."""
from __future__ import annotations

import base64
import hashlib
import secrets
import time
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlencode

import httpx

from ..config import get_settings
from .base import ProviderFailed

UA = {"User-Agent": "ClipKaro/1.0"}


@dataclass
class Account:
    platform: str
    account_id: str
    name: str
    tokens: dict
    avatar: str = ""
    expires_in: int | None = None
    meta: dict = field(default_factory=dict)


@dataclass
class Published:
    url: str
    external_id: str = ""


def pkce_pair() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def _ok(r: httpx.Response, what: str) -> dict:
    if r.status_code >= 300:
        raise ProviderFailed(f"{what} {r.status_code}: {r.text[:300]}")
    try:
        return r.json() if r.content else {}
    except ValueError:
        return {}


class Publisher:
    name = ""
    label = ""
    needs = ""          # env vars, shown in the UI when not configured
    review_note = ""    # what the platform requires before public posting
    pkce = False

    def configured(self) -> bool:
        return False

    def auth_url(self, state: str, redirect: str, challenge: str) -> str:
        raise NotImplementedError

    def exchange(self, code: str, redirect: str, verifier: str) -> list[Account]:
        raise NotImplementedError

    def refresh(self, tokens: dict) -> dict | None:
        return None

    def publish(self, tokens: dict, meta: dict, video: Path, public_url: str, caption: str, title: str) -> Published:
        raise NotImplementedError


# ------------------------------------------------------------------ YouTube (Shorts)
class YouTubePublisher(Publisher):
    name, label = "youtube", "YouTube Shorts"
    needs = "GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET (YouTube Data API enabled)"
    review_note = "Until Google verifies your app, uploads are private (you can make them public in YouTube Studio)."
    SCOPES = "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly"

    def configured(self) -> bool:
        s = get_settings()
        return bool(s.google_client_id and s.google_client_secret)

    def auth_url(self, state, redirect, challenge):
        return "https://accounts.google.com/o/oauth2/v2/auth?" + urlencode({
            "client_id": get_settings().google_client_id, "redirect_uri": redirect, "response_type": "code",
            "scope": self.SCOPES, "access_type": "offline", "prompt": "consent", "state": state,
            "include_granted_scopes": "true"})

    def _token(self, data: dict) -> dict:
        s = get_settings()
        return _ok(httpx.post("https://oauth2.googleapis.com/token", timeout=30, data={
            **data, "client_id": s.google_client_id, "client_secret": s.google_client_secret}), "Google token")

    def exchange(self, code, redirect, verifier):
        tok = self._token({"code": code, "redirect_uri": redirect, "grant_type": "authorization_code"})
        ch = _ok(httpx.get("https://www.googleapis.com/youtube/v3/channels", timeout=20,
                           params={"part": "snippet", "mine": "true"},
                           headers={"Authorization": f"Bearer {tok['access_token']}"}), "YouTube channel")
        items = ch.get("items") or []
        if not items:
            raise ProviderFailed("This Google account has no YouTube channel.")
        sn = items[0]["snippet"]
        return [Account("youtube", items[0]["id"], sn.get("title", "YouTube"), tok,
                        (sn.get("thumbnails", {}).get("default") or {}).get("url", ""), tok.get("expires_in"))]

    def refresh(self, tokens):
        if not tokens.get("refresh_token"):
            return None
        new = self._token({"refresh_token": tokens["refresh_token"], "grant_type": "refresh_token"})
        return {**tokens, **new}

    def publish(self, tokens, meta, video, public_url, caption, title):
        size = video.stat().st_size
        t = (title or caption or "New video")[:90]
        if "#shorts" not in t.lower():
            t = (t[:90] + " #Shorts")[:100]
        r = httpx.post("https://www.googleapis.com/upload/youtube/v3/videos", timeout=60,
                       params={"uploadType": "resumable", "part": "snippet,status"},
                       headers={"Authorization": f"Bearer {tokens['access_token']}", "X-Upload-Content-Type": "video/mp4",
                                "X-Upload-Content-Length": str(size)},
                       json={"snippet": {"title": t, "description": caption[:4900], "categoryId": "22"},
                             "status": {"privacyStatus": meta.get("privacy", "public"), "selfDeclaredMadeForKids": False}})
        _ok(r, "YouTube init")
        loc = r.headers.get("location")
        if not loc:
            raise ProviderFailed("YouTube did not return an upload URL")
        with open(video, "rb") as f:
            up = httpx.put(loc, content=f.read(), timeout=900, headers={"Content-Type": "video/mp4"})
        vid = _ok(up, "YouTube upload").get("id", "")
        return Published(f"https://youtube.com/shorts/{vid}", vid)


# ------------------------------------------------------------------ Meta: Instagram Reels + Facebook Page videos
class MetaPublisher(Publisher):
    name, label = "meta", "Instagram & Facebook"
    needs = "META_APP_ID + META_APP_SECRET (Facebook Login + Instagram Graph API)"
    review_note = "Needs an Instagram Business/Creator account linked to a Facebook Page, and Meta app review for other users."
    V = "v21.0"
    SCOPES = "instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement,pages_manage_posts,business_management"

    def configured(self) -> bool:
        s = get_settings()
        return bool(s.meta_app_id and s.meta_app_secret)

    def auth_url(self, state, redirect, challenge):
        return f"https://www.facebook.com/{self.V}/dialog/oauth?" + urlencode({
            "client_id": get_settings().meta_app_id, "redirect_uri": redirect, "state": state, "scope": self.SCOPES,
            "response_type": "code"})

    def exchange(self, code, redirect, verifier):
        s = get_settings()
        g = f"https://graph.facebook.com/{self.V}"
        short = _ok(httpx.get(f"{g}/oauth/access_token", timeout=30, params={
            "client_id": s.meta_app_id, "client_secret": s.meta_app_secret, "redirect_uri": redirect, "code": code}),
            "Meta token")
        long = _ok(httpx.get(f"{g}/oauth/access_token", timeout=30, params={
            "grant_type": "fb_exchange_token", "client_id": s.meta_app_id, "client_secret": s.meta_app_secret,
            "fb_exchange_token": short["access_token"]}), "Meta long-lived token")
        pages = _ok(httpx.get(f"{g}/me/accounts", timeout=30, params={
            "access_token": long["access_token"],
            "fields": "id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}"}),
            "Meta pages").get("data", [])
        out: list[Account] = []
        for p in pages:
            ptok = {"access_token": p["access_token"]}  # page tokens from a long-lived user token don't expire
            out.append(Account("facebook", p["id"], p["name"], ptok, ((p.get("picture") or {}).get("data") or {}).get("url", ""),
                               None, {"page_id": p["id"]}))
            ig = p.get("instagram_business_account")
            if ig:
                out.append(Account("instagram", ig["id"], "@" + ig.get("username", "instagram"), ptok,
                                   ig.get("profile_picture_url", ""), None, {"ig_user_id": ig["id"], "page_id": p["id"]}))
        if not out:
            raise ProviderFailed("No Facebook Page found. Instagram auto-posting needs a Business/Creator account linked to a Page.")
        return out

    def publish(self, tokens, meta, video, public_url, caption, title):
        g = f"https://graph.facebook.com/{self.V}"
        tok = tokens["access_token"]
        if meta.get("ig_user_id"):
            ig = meta["ig_user_id"]
            c = _ok(httpx.post(f"{g}/{ig}/media", timeout=60, data={
                "media_type": "REELS", "video_url": public_url, "caption": caption[:2200], "share_to_feed": "true",
                "access_token": tok}), "Instagram container")
            cid = c["id"]
            for _ in range(90):  # Instagram fetches and processes the video
                st = _ok(httpx.get(f"{g}/{cid}", timeout=30, params={"fields": "status_code,status", "access_token": tok}),
                         "Instagram status")
                if st.get("status_code") == "FINISHED":
                    break
                if st.get("status_code") in ("ERROR", "EXPIRED"):
                    raise ProviderFailed(f"Instagram processing failed: {st.get('status', '')}")
                time.sleep(5)
            pub = _ok(httpx.post(f"{g}/{ig}/media_publish", timeout=60, data={"creation_id": cid, "access_token": tok}),
                      "Instagram publish")
            link = _ok(httpx.get(f"{g}/{pub['id']}", timeout=30, params={"fields": "permalink", "access_token": tok}),
                       "Instagram permalink").get("permalink", "")
            return Published(link or "https://instagram.com", pub["id"])
        page = meta["page_id"]
        r = _ok(httpx.post(f"https://graph-video.facebook.com/{self.V}/{page}/videos", timeout=300, data={
            "file_url": public_url, "description": caption[:5000], "access_token": tok}), "Facebook video")
        return Published(f"https://www.facebook.com/{page}/videos/{r.get('id', '')}", r.get("id", ""))


# ------------------------------------------------------------------ TikTok (Content Posting API)
class TikTokPublisher(Publisher):
    name, label = "tiktok", "TikTok"
    needs = "TIKTOK_CLIENT_KEY + TIKTOK_CLIENT_SECRET (Content Posting API, Direct Post)"
    review_note = "Until TikTok audits your app, posts are visible only to the account owner (SELF_ONLY)."
    API = "https://open.tiktokapis.com/v2"

    def configured(self) -> bool:
        s = get_settings()
        return bool(s.tiktok_client_key and s.tiktok_client_secret)

    def auth_url(self, state, redirect, challenge):
        return "https://www.tiktok.com/v2/auth/authorize/?" + urlencode({
            "client_key": get_settings().tiktok_client_key, "scope": "user.info.basic,video.publish",
            "response_type": "code", "redirect_uri": redirect, "state": state})

    def _token(self, data: dict) -> dict:
        s = get_settings()
        return _ok(httpx.post(f"{self.API}/oauth/token/", timeout=30, data={
            **data, "client_key": s.tiktok_client_key, "client_secret": s.tiktok_client_secret}), "TikTok token")

    def exchange(self, code, redirect, verifier):
        tok = self._token({"code": code, "grant_type": "authorization_code", "redirect_uri": redirect})
        u = _ok(httpx.get(f"{self.API}/user/info/", timeout=20, params={"fields": "open_id,display_name,avatar_url,username"},
                          headers={"Authorization": f"Bearer {tok['access_token']}"}), "TikTok user").get("data", {}).get("user", {})
        return [Account("tiktok", u.get("open_id", tok.get("open_id", "")), u.get("display_name", "TikTok"), tok,
                        u.get("avatar_url", ""), tok.get("expires_in"), {"username": u.get("username", "")})]

    def refresh(self, tokens):
        if not tokens.get("refresh_token"):
            return None
        return {**tokens, **self._token({"grant_type": "refresh_token", "refresh_token": tokens["refresh_token"]})}

    def publish(self, tokens, meta, video, public_url, caption, title):
        h = {"Authorization": f"Bearer {tokens['access_token']}", "Content-Type": "application/json; charset=UTF-8"}
        info = _ok(httpx.post(f"{self.API}/post/publish/creator_info/query/", headers=h, timeout=30), "TikTok creator").get("data", {})
        opts = info.get("privacy_level_options") or ["SELF_ONLY"]
        privacy = "PUBLIC_TO_EVERYONE" if "PUBLIC_TO_EVERYONE" in opts else opts[0]
        size = video.stat().st_size
        init = _ok(httpx.post(f"{self.API}/post/publish/video/init/", headers=h, timeout=60, json={
            "post_info": {"title": caption[:2200], "privacy_level": privacy, "disable_comment": False},
            "source_info": {"source": "FILE_UPLOAD", "video_size": size, "chunk_size": size, "total_chunk_count": 1}}),
            "TikTok init").get("data", {})
        with open(video, "rb") as f:
            _ok(httpx.put(init["upload_url"], content=f.read(), timeout=900, headers={
                "Content-Type": "video/mp4", "Content-Range": f"bytes 0-{size - 1}/{size}"}), "TikTok upload")
        pid = init["publish_id"]
        for _ in range(60):
            st = _ok(httpx.post(f"{self.API}/post/publish/status/fetch/", headers=h, timeout=30,
                                json={"publish_id": pid}), "TikTok status").get("data", {})
            if st.get("status") == "PUBLISH_COMPLETE":
                ids = st.get("publicaly_available_post_id") or []
                user = meta.get("username", "")
                return Published(f"https://www.tiktok.com/@{user}/video/{ids[0]}" if ids and user else
                                 "https://www.tiktok.com/", str(ids[0]) if ids else pid)
            if st.get("status") == "FAILED":
                raise ProviderFailed(f"TikTok: {st.get('fail_reason', 'failed')}")
            time.sleep(5)
        return Published("https://www.tiktok.com/", pid)  # still processing; TikTok finishes it


# ------------------------------------------------------------------ LinkedIn
class LinkedInPublisher(Publisher):
    name, label = "linkedin", "LinkedIn"
    needs = "LINKEDIN_CLIENT_ID + LINKEDIN_CLIENT_SECRET (products: Sign In with LinkedIn + Share on LinkedIn)"
    review_note = "Self-serve: no review needed to post to the connected member's own profile."
    VERSION = "202505"

    def configured(self) -> bool:
        s = get_settings()
        return bool(s.linkedin_client_id and s.linkedin_client_secret)

    def auth_url(self, state, redirect, challenge):
        return "https://www.linkedin.com/oauth/v2/authorization?" + urlencode({
            "response_type": "code", "client_id": get_settings().linkedin_client_id, "redirect_uri": redirect,
            "state": state, "scope": "openid profile w_member_social"})

    def exchange(self, code, redirect, verifier):
        s = get_settings()
        tok = _ok(httpx.post("https://www.linkedin.com/oauth/v2/accessToken", timeout=30, data={
            "grant_type": "authorization_code", "code": code, "redirect_uri": redirect,
            "client_id": s.linkedin_client_id, "client_secret": s.linkedin_client_secret}), "LinkedIn token")
        me = _ok(httpx.get("https://api.linkedin.com/v2/userinfo", timeout=20,
                           headers={"Authorization": f"Bearer {tok['access_token']}"}), "LinkedIn profile")
        return [Account("linkedin", me["sub"], me.get("name", "LinkedIn"), tok, me.get("picture", ""),
                        tok.get("expires_in"), {"author": f"urn:li:person:{me['sub']}"})]

    def publish(self, tokens, meta, video, public_url, caption, title):
        h = {"Authorization": f"Bearer {tokens['access_token']}", "LinkedIn-Version": self.VERSION,
             "X-Restli-Protocol-Version": "2.0.0"}
        size = video.stat().st_size
        init = _ok(httpx.post("https://api.linkedin.com/rest/videos", params={"action": "initializeUpload"}, headers=h,
                              timeout=60, json={"initializeUploadRequest": {"owner": meta["author"], "fileSizeBytes": size,
                                                                            "uploadCaptions": False, "uploadThumbnail": False}}),
                   "LinkedIn init")["value"]
        data = video.read_bytes()
        etags = []
        for part in init["uploadInstructions"]:
            r = httpx.put(part["uploadUrl"], content=data[part["firstByte"]:part["lastByte"] + 1], timeout=600,
                          headers={"Content-Type": "application/octet-stream"})
            _ok(r, "LinkedIn upload")
            etags.append(r.headers.get("etag", ""))
        _ok(httpx.post("https://api.linkedin.com/rest/videos", params={"action": "finalizeUpload"}, headers=h, timeout=60,
                       json={"finalizeUploadRequest": {"video": init["video"], "uploadToken": init.get("uploadToken", ""),
                                                       "uploadedPartIds": etags}}), "LinkedIn finalize")
        r = httpx.post("https://api.linkedin.com/rest/posts", headers=h, timeout=60, json={
            "author": meta["author"], "commentary": caption[:2900], "visibility": "PUBLIC",
            "distribution": {"feedDistribution": "MAIN_FEED", "targetEntities": [], "thirdPartyDistributionChannels": []},
            "content": {"media": {"title": (title or "Video")[:200], "id": init["video"]}},
            "lifecycleState": "PUBLISHED", "isReshareDisabledByAuthor": False})
        _ok(r, "LinkedIn post")
        urn = r.headers.get("x-restli-id", "")
        return Published(f"https://www.linkedin.com/feed/update/{urn}" if urn else "https://www.linkedin.com/feed/", urn)


# ------------------------------------------------------------------ X (Twitter)
class XPublisher(Publisher):
    name, label = "x", "X (Twitter)"
    needs = "X_CLIENT_ID + X_CLIENT_SECRET (OAuth 2.0, read+write app)"
    review_note = "Posting uses your X API tier limits (the free tier allows a small number of posts per month)."
    pkce = True
    API = "https://api.x.com/2"

    def configured(self) -> bool:
        s = get_settings()
        return bool(s.x_client_id and s.x_client_secret)

    def auth_url(self, state, redirect, challenge):
        return "https://x.com/i/oauth2/authorize?" + urlencode({
            "response_type": "code", "client_id": get_settings().x_client_id, "redirect_uri": redirect, "state": state,
            "scope": "tweet.read tweet.write users.read media.write offline.access", "code_challenge": challenge,
            "code_challenge_method": "S256"})

    def _token(self, data: dict) -> dict:
        s = get_settings()
        return _ok(httpx.post(f"{self.API}/oauth2/token", timeout=30, data={**data, "client_id": s.x_client_id},
                              auth=(s.x_client_id, s.x_client_secret)), "X token")

    def exchange(self, code, redirect, verifier):
        tok = self._token({"code": code, "grant_type": "authorization_code", "redirect_uri": redirect,
                           "code_verifier": verifier})
        me = _ok(httpx.get(f"{self.API}/users/me", timeout=20, params={"user.fields": "profile_image_url"},
                           headers={"Authorization": f"Bearer {tok['access_token']}"}), "X profile").get("data", {})
        return [Account("x", me.get("id", ""), "@" + me.get("username", "x"), tok, me.get("profile_image_url", ""),
                        tok.get("expires_in"), {"username": me.get("username", "")})]

    def refresh(self, tokens):
        if not tokens.get("refresh_token"):
            return None
        return {**tokens, **self._token({"grant_type": "refresh_token", "refresh_token": tokens["refresh_token"]})}

    def publish(self, tokens, meta, video, public_url, caption, title):
        h = {"Authorization": f"Bearer {tokens['access_token']}"}
        data = video.read_bytes()
        init = _ok(httpx.post(f"{self.API}/media/upload/initialize", headers=h, timeout=60, json={
            "media_type": "video/mp4", "total_bytes": len(data), "media_category": "tweet_video"}), "X media init")
        mid = (init.get("data") or {}).get("id") or init.get("media_id_string")
        chunk = 4 * 1024 * 1024
        for i in range(0, len(data), chunk):
            _ok(httpx.post(f"{self.API}/media/upload/{mid}/append", headers=h, timeout=300,
                           data={"segment_index": str(i // chunk)}, files={"media": ("clip.mp4", data[i:i + chunk])}),
                "X media append")
        fin = _ok(httpx.post(f"{self.API}/media/upload/{mid}/finalize", headers=h, timeout=60), "X media finalize")
        info = (fin.get("data") or {}).get("processing_info") or {}
        for _ in range(60):
            if not info or info.get("state") in ("succeeded", None):
                break
            if info.get("state") == "failed":
                raise ProviderFailed("X could not process the video")
            time.sleep(max(int(info.get("check_after_secs", 3)), 1))
            st = _ok(httpx.get(f"{self.API}/media/upload", headers=h, timeout=30,
                               params={"command": "STATUS", "media_id": mid}), "X media status")
            info = (st.get("data") or {}).get("processing_info") or {}
        tw = _ok(httpx.post(f"{self.API}/tweets", headers=h, timeout=60,
                            json={"text": caption[:280], "media": {"media_ids": [str(mid)]}}), "X post").get("data", {})
        return Published(f"https://x.com/{meta.get('username', 'i')}/status/{tw.get('id', '')}", tw.get("id", ""))


# ------------------------------------------------------------------ Postiz (one API key, many platforms)
class PostizPublisher(Publisher):
    """Self-hosted or cloud Postiz. Accounts are connected in Postiz; ClipKaro lists its channels."""
    name, label = "postiz", "Postiz (all platforms)"
    needs = "A Postiz API key (Postiz -> Settings -> Public API)"
    review_note = "Postiz handles the platform apps; works for every network Postiz supports."
    MAP = {"instagram-standalone": "instagram", "instagram": "instagram", "youtube": "youtube", "tiktok": "tiktok",
           "linkedin": "linkedin", "linkedin-page": "linkedin", "x": "x", "facebook": "facebook", "threads": "threads"}

    def configured(self) -> bool:
        return True  # key is entered by the user

    @staticmethod
    def base(url: str | None) -> str:
        return (url or get_settings().postiz_url or "https://api.postiz.com/public/v1").rstrip("/")

    def channels(self, api_key: str, url: str | None) -> list[Account]:
        r = _ok(httpx.get(f"{self.base(url)}/integrations", headers={"Authorization": api_key}, timeout=30), "Postiz")
        out = []
        for ch in r if isinstance(r, list) else r.get("integrations", []):
            pl = self.MAP.get(ch.get("identifier") or ch.get("providerIdentifier", ""), "")
            if not pl or ch.get("disabled"):
                continue
            out.append(Account(pl, ch["id"], ch.get("name", pl), {"api_key": api_key}, ch.get("picture", ""), None,
                               {"via": "postiz", "postiz_url": self.base(url), "integration": ch["id"]}))
        return out

    def publish(self, tokens, meta, video, public_url, caption, title):
        from datetime import datetime, timezone

        base, h = meta["postiz_url"], {"Authorization": tokens["api_key"]}
        with open(video, "rb") as f:
            up = _ok(httpx.post(f"{base}/upload", headers=h, timeout=600, files={"file": ("clip.mp4", f, "video/mp4")}),
                     "Postiz upload")
        body = {"type": "now", "shortLink": False, "date": datetime.now(timezone.utc).isoformat(), "tags": [],
                "posts": [{"integration": {"id": meta["integration"]},
                           "value": [{"content": caption, "image": [{"id": up.get("id", ""), "path": up.get("path", "")}]}],
                           "settings": {"title": title[:100], "type": "public" if meta.get("platform") == "youtube" else None}}]}
        res = _ok(httpx.post(f"{base}/posts", headers=h, timeout=60, json=body), "Postiz post")
        pid = (res[0] if isinstance(res, list) and res else res or {}).get("postId", "")
        return Published("", str(pid))


# ------------------------------------------------------------------ mock (dev / tests / demo)
class MockPublisher(Publisher):
    name, label = "mock", "Demo account"
    needs = "dev mode only"

    def configured(self) -> bool:
        return get_settings().env == "dev"

    def publish(self, tokens, meta, video, public_url, caption, title):
        if not video.exists() or video.stat().st_size == 0:
            raise ProviderFailed("empty video")
        pid = secrets.token_hex(5)
        return Published(f"https://example.com/{meta.get('platform', 'post')}/{pid}", pid)


PUBLISHERS: dict[str, Publisher] = {p.name: p for p in (
    YouTubePublisher(), MetaPublisher(), TikTokPublisher(), LinkedInPublisher(), XPublisher(), PostizPublisher(),
    MockPublisher())}
# which publisher posts for a calendar platform (direct connection)
FOR_PLATFORM = {"youtube": "youtube", "instagram": "meta", "facebook": "meta", "tiktok": "tiktok",
                "linkedin": "linkedin", "x": "x"}
