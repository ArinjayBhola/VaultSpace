# Media links

Use **Add media link** on Overview, My files, a folder, or Gallery. Links use normal file records: rename, star, collection membership, folder moves, trash/restore, sharing, and private-folder gallery exclusions apply. File details and the file page offer **View source URL**, **Open URL**, and **Copy link**.

## How support grows dynamically

The resolver uses standards rather than a fixed list of site handlers:

1. Match the submitted URL against the [oEmbed provider directory](https://oembed.com/providers.json), refreshed at most once every 24 hours per server instance. A bundled snapshot of 411 directory entries is the fallback if the directory is unavailable. Directory membership does not guarantee a playable result.
2. Ask a matching provider for an image URL or player iframe. YouTube watch/short/live/share URLs and Vimeo URLs follow this same path, without YouTube/Vimeo-specific application handlers.
3. If needed, fetch the webpage and discover its `application/json+oembed` endpoint, including providers absent from the directory.
4. Fall back to Open Graph/Twitter player metadata, JSON-LD `VideoObject`/`ImageObject`, and native HTML video sources or published image metadata.
5. Validate the result before saving. Pages with video metadata are not silently converted into poster-only image entries when their video is unavailable.

Direct images/videos are downloaded to private R2 storage and retain the submitted source URL. Recognized image formats that the browser cannot display directly are converted to WebP when the installed image decoder supports them, within the existing processing byte limit (at most 50 MiB) and a 40-megapixel input limit. Existing upload size/quota settings apply; downloads time out after four minutes. Slow or large files can be uploaded normally.

Hosted videos save a small player descriptor and, when available, a private WebP poster. The video stays with its provider. Playback uses a sandboxed iframe built from a validated HTTPS player URL; provider HTML/scripts are never executed in the app. Original media bytes and posters use existing authenticated browser caching. Hosted-player caching is controlled by the provider. **Save source link** exports a `.url` shortcut; it does not download the hosted video. The saved link size represents its descriptor, not the hosted video's size.

## Add providers without changing application code

Normal users only need **Add media link → paste a link → Add media**. Direct image URLs, including signed Picsum URLs, do not require provider setup.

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

The resolver reports unsupported links rather than saving an unplayable bookmark. If a saved player later stops working, its source link remains available. No fixed provider count or downloader can guarantee all sites indefinitely.
