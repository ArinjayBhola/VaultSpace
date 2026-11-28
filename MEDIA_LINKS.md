# Media links

Use **Add media link** on Overview, My files, a folder, or Gallery, then **Save link**. External links store URL and preview metadata in the database only. They never create R2 objects, upload sessions, stored thumbnails, or media-processing jobs. Use **Upload files** to store actual file bytes in Cloudflare R2.

Links use normal file records: rename, star, collection membership, folder moves, trash/restore, sharing, and private-folder gallery exclusions apply. File details and the file page offer **View source URL**, **Open URL**, and **Copy link**. Detected images/videos appear in Gallery outside private folders. Plain bookmarks appear in files/folders and collections, not Gallery.

## How support grows dynamically

The resolver uses standards rather than a fixed list of site handlers:

1. Match the submitted URL against the [oEmbed provider directory](https://oembed.com/providers.json), refreshed at most once every 24 hours per server instance. A bundled snapshot of 411 directory entries is the fallback if the directory is unavailable. Directory membership does not guarantee a playable result.
2. Ask a matching provider for an image URL or player iframe. YouTube watch/short/live/share URLs and Vimeo URLs follow this same path, without YouTube/Vimeo-specific application handlers.
3. If needed, fetch the webpage and discover its `application/json+oembed` endpoint from HTML or HTTP `Link` headers, including providers absent from the directory. Redirected links use the final page URL for the metadata request and relative player URLs, while retaining the originally submitted source URL.
4. Fall back to Open Graph/Twitter player metadata, JSON-LD `VideoObject`/`ImageObject`, and native HTML video sources or published image metadata.
5. Validate a preview before saving. If detection fails, show a warning and **Save link anyway**; no record is created until that confirmation. Users can also choose **Just save the link — skip the preview**, which saves immediately without contacting the external site. Pages with video metadata are not silently converted into poster-only image entries.

Direct image/video links retain their remote media URL. Preview detection reads only a bounded header sample; playback and image display load from the original website through an authenticated redirect. No media copy or format conversion is performed. Upload size/quota settings do not apply to links; stored media usage is zero bytes. Remote image/video caching follows the source website's HTTP cache headers.

Hosted videos save a player URL and optional remote poster URL in the database. The video and poster stay with the provider. Playback uses a sandboxed iframe built from a validated HTTPS player URL; provider HTML/scripts are never executed in the app. Hosted-player caching is controlled by the provider. **Save source link** exports a `.url` shortcut for any external link. Unsupported pages render a bookmark card with an **Open saved link** action.

Apply migration 0013 with `npm run db:migrate` before using database-only links. It allows a null R2 object key and zero stored media bytes for external records, while retaining required storage keys and positive sizes for uploaded files. Existing media imported by older app versions keeps its stored copies; the migration does not delete or convert existing files.

## Add providers without changing application code

Normal users only need **Add media link → paste a link → Save link**. Direct image URLs, including signed Picsum URLs, do not require provider setup.

For a setup check, open **Settings → Media links**, paste an image/video link, and choose **Check link**. The app identifies the media and offers **Add this image/video** with the same URL prefilled. It reads at most an 8 KiB media sample rather than downloading the whole file during this check. When a new website advertises a usable oEmbed endpoint, its name, endpoint, and URL pattern are detected and saved automatically. Built-in providers and direct media do not create unnecessary custom entries. Checking a link does not add media to the vault.

**Advanced provider settings (optional)** retains manual setup for custom integrations. Enter a display name, website URL, and public oEmbed API URL. Supported URL patterns are optional: leaving them blank matches links on that website; otherwise enter one pattern per line using `*` for variable parts.

Saved website setup applies immediately to new media links, without Vercel environment variables, hosted directory JSON, restarts, or redeployment. It is stored in the database for the signed-in owner and works across devices. Advanced settings allow editing, enabling/disabling, or removing entries. Enabled custom providers are tried before the built-in directory; disabling a custom entry does not disable automatic detection or built-in support for that website. Changes do not rewrite already saved player links or files. Apply migration 0012 with `npm run db:migrate` before using provider management.

For a site you control, publish an [oEmbed discovery link](https://oembed.com/#section4) in the page's HTML, and return a JSON `photo` response with `url`, or a `video` response whose `html` contains an HTTPS player iframe. This is discovered automatically on submission.

An optional alternative for centrally managed provider directories is still available: host a public JSON directory in the same format as the official directory and configure the server:

```dotenv
OEMBED_PROVIDERS_URL=https://your-domain.example/media-providers.json
```

Example directory:

```json
[
  {
    "provider_name": "My video service",
    "provider_url": "https://video.example",
    "endpoints": [
      {
        "schemes": ["https://video.example/watch/*"],
        "url": "https://video.example/oembed",
        "formats": ["json"]
      }
    ]
  }
]
```

Custom directory entries take precedence and refresh with the public directory. Updating the JSON adds providers without editing/redeploying the app; initially setting an environment variable still requires restarting/redeploying the server. Failed registry fetches retry after five minutes. An oEmbed endpoint that requires credentials needs a server-side adapter you control which exposes the permitted public metadata; do not put API keys into a client URL. A provider can also register with the official directory to make its support discoverable by other applications.

## Why every URL cannot be guaranteed

The app can automatically detect public media and standard embeds; it cannot make a provider grant access or supply a player. Login-only/private media, disabled or domain-restricted embeds, DRM, deleted content, bot protection, provider outages, unsupported browser codecs, streaming playlists, and widgets that require arbitrary provider scripts can prevent in-app playback. Some client-rendered webpages publish no usable server-readable metadata. Provider APIs or additional adapters are necessary for exceptions. A successful oEmbed response still does not guarantee playback on every device or domain.

Preview restrictions do not prevent saving a URL. Unsupported links can be confirmed as bookmarks or saved directly using the link-only option. If a saved player later stops working, its source link remains available. No fixed provider count or resolver can guarantee playback for all sites indefinitely.

Preview warnings report observed failures (such as HTTP 403, unreadable provider data, or missing page metadata). A detection failure does not prove that a website has no embeddable player.

If a direct image or MP4/WebM URL returns HTTP 403 to the server's check, **Save as image/video anyway** saves it as external media after confirmation, so it remains eligible for Gallery and normal folder/privacy rules. **Save as bookmark** remains available. This fallback uses the filename as a hint and retains public-address validation; it does not claim the media was verified. The browser loads the original source URL without a server download or R2 copy. Some websites treat hosting-provider IPs differently from local connections, so production checks can fail even when local checks work. Source restrictions can still prevent browser display; no provider setting guarantees access.
