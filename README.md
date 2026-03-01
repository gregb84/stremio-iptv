# Your EPG IPTV for Stremio

A Stremio addon that connects your Xtream Codes IPTV subscription to Stremio with EPG support, timezone-aware guide data, multi-provider merging, and IMDb ID lookup.

## Features
- Live TV, VOD movies, and series catalogs from your IPTV provider.
- EPG data with per-provider timezone selection.
- Multi-provider support with merged channel groups based on channel names.
- IMDb ID lookup to map Stremio metadata to IPTV streams.
- Simple web-based configuration page that generates the install link.

## Requirements
- Node.js 18+
- An IPTV subscription with Xtream Codes-compatible credentials (free M3U lists are not supported).

## Run locally
```bash
npm install
npm start
```

Then open:
```
http://127.0.0.1:3649/configure
```

## Configure the addon
1. Enter your provider **BaseURL**, **username**, and **password**.
2. Select a **timezone** to align the EPG to your local schedule.
3. (Optional) Click **Add Another Provider** to merge additional IPTV sources.
4. Click **Install** to generate the Stremio install link.

The install link follows this pattern:
```
http(s)://<host>/<base64-config>/manifest.json
```

The configuration payload is base64-encoded JSON. A single provider is encoded as:
```json
{
  "BaseURL": "http://example.com:port",
  "username": "user",
  "password": "pass",
  "timezone": "UTC"
}
```

Multiple providers are encoded as:
```json
{
  "providers": [
    {
      "BaseURL": "http://provider-one.com:port",
      "username": "user",
      "password": "pass",
      "timezone": "UTC"
    },
    {
      "BaseURL": "http://provider-two.com:port",
      "username": "user",
      "password": "pass",
      "timezone": "Europe/Paris"
    }
  ]
}
```

## Docker
```bash
docker build -t your-iptv .
docker run -p 3649:3649 your-iptv
```

## License
ISC
