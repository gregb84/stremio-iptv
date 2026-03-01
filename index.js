const express = require("express");
const app = express();
const axios = require('axios').default;
const config = require('./config');
const MANIFEST = require('./manifest');
const { getManifest, getCatalog, getMeta, getUserData, getGroupedChannels, getVodStreamsFromAllProviders, getBaseName, getQualityLabel, decodeGroupId } = require("./addon");
const { createXtreamModule } = require("./xtream-module");

const NodeCache = require("node-cache");
const myCache = new NodeCache({ stdTTL: 200 });

var respond = function (res, data) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Content-Type', 'application/json');
    res.send(data);
};

app.engine('html', require('ejs').renderFile);
app.set('views', __dirname);

app.get("/", function (req, res) {
    res.redirect("/configure")
});

app.get("/:userConf?/configure", function (req, res) {
    const newManifest = { ...{ MANIFEST } };
    res.render('configure.html', newManifest);
});

// API endpoint used by the configure page to fetch live categories for a provider
// so the user can choose which ones to show in Stremio
app.get('/api/categories', async function (req, res) {
    const { baseURL, username, password } = req.query;

    if (!baseURL || !username || !password) {
        return respond(res, { error: 'Missing baseURL, username or password' });
    }

    try {
        const response = await axios({
            url: `${baseURL}/player_api.php`,
            params: { username, password, action: 'get_live_categories' },
            timeout: 15000
        });

        const categories = (response.data || []).map(c => c.category_name).filter(Boolean);
        respond(res, { categories });
    } catch (error) {
        console.error('Error fetching live categories:', error.message);
        respond(res, { error: 'Failed to connect to provider. Check your credentials.' });
    }
});

app.get('/manifest.json', function (req, res) {
    const newManifest = { ...MANIFEST };
    newManifest.behaviorHints.configurationRequired = true;
    respond(res, newManifest);
});

app.get('/:userConf/manifest.json', async function (req, res) {
    let newManifest = { ...MANIFEST };
    if (!((req || {}).params || {}).userConf) {
        newManifest.behaviorHints.configurationRequired = true;
        respond(res, newManifest);
    } else {
        try {
            if (myCache.has(`manifest-${req.params.userConf}`)) {
                respond(res, myCache.get(`manifest-${req.params.userConf}`))
            } else {
                newManifest = await getManifest(req.params.userConf)
                if (newManifest && newManifest.id) {
                    myCache.set(`manifest-${req.params.userConf}`, newManifest)
                }
                respond(res, newManifest);
            }
        } catch (error) {
            console.log(error)
            respond(res, { error: error })
        }
    }
});

app.get('/:userConf/catalog/:type/:id/:extra?.json', async function (req, res) {
    let { userConf, type, id, extra } = req.params
    let extraObj

    if (extra) {
        try {
            extraObj = JSON.parse('{"' + decodeURI(extra.replace(/&/g, "\",\"").replace(/=/g, "\":\"")) + '"}')
        } catch (error) {
            console.log(error)
            return respond(res, { metas: [] })
        }
    }

    if (extraObj && extraObj.genre && extraObj.genre.includes("+")) {
        extraObj.genre = extraObj.genre.replace(/\+/g, ' ')
    }

    let metas = []
    try {
        if (myCache.has(`catalog-${userConf}-${type}-${id}-${extra}`)) {
            respond(res, myCache.get(`catalog-${userConf}-${type}-${id}-${extra}`))
        } else {
            metas = await getCatalog(userConf, type, extraObj?.genre, extraObj?.search)
            if (metas.length > 0) {
                myCache.set(`catalog-${userConf}-${type}-${id}-${extra}`, { metas: metas })
            }
            respond(res, { metas: metas })
        }
    } catch (error) {
        console.log(error)
        respond(res, { metas: [] })
    }
});

app.get('/:userConf/meta/:type/:id.json', async function (req, res) {
    let { userConf, type, id } = req.params

    try {
        if (myCache.has(`meta-${userConf}-${type}-${id}`)) {
            respond(res, myCache.get(`meta-${userConf}-${type}-${id}`))
        } else {
            const meta = await getMeta(userConf, type, id)
            if (meta && meta.id) {
                myCache.set(`meta-${userConf}-${type}-${id}`, { meta: meta })
            }
            respond(res, { meta: meta })
        }
    } catch (error) {
        console.log(error)
        respond(res, { error })
    }
});

app.get('/:userConf/stream/:type/:id.json', async function (req, res) {
    let { userConf, type, id } = req.params;
    const config = getUserData(userConf);

    if (id.startsWith('tt')) {
        // Handle IMDb IDs — search all providers
        let streams = [];
        
        await Promise.all(config.providers.map(async (provider) => {
            try {
                const xtreamModule = createXtreamModule(provider.baseURL, provider.username, provider.password);
                const xtreamResponse = await xtreamModule(id);
                if (xtreamResponse && xtreamResponse.contentUrl) {
                    console.log(`Stream URL for IMDb ID from provider ${provider.domainName}:`, xtreamResponse.contentUrl);
                    streams.push({
                        url: xtreamResponse.contentUrl,
                        name: `[${provider.domainName}] ${xtreamResponse.title}`
                    });
                }
            } catch (error) {
                console.error(`Xtream module error for provider ${provider.domainName}:`, error);
            }
        }));

        if (streams.length > 0) {
            respond(res, { streams });
        } else {
            console.log('No stream found for IMDb ID:', id);
            respond(res, { streams: [] });
        }
    } else {
        let extension = "mp4";
        const parts = id.split(":");
        let stream = [];
        
        if (type === "tv") {
            const isGroup = parts.length >= 3 && parts[1] === 'grp';
            if (isGroup) {
                const encodedName = parts.slice(2).join(':');
                const baseName = decodeGroupId(encodedName);
                const qualityOrder = ['UHD', 'FHD', 'HD', 'SD', ''];
                let channels;
                try {
                    channels = await getGroupedChannels(config, baseName);
                } catch (error) {
                    console.error('Error fetching grouped channels:', error);
                    return respond(res, { streams: [] });
                }
                channels.sort((a, b) => {
                    const aQ = qualityOrder.indexOf(getQualityLabel(a.name));
                    const bQ = qualityOrder.indexOf(getQualityLabel(b.name));
                    return (aQ === -1 ? 99 : aQ) - (bQ === -1 ? 99 : bQ);
                });
                stream = channels.map(channel => {
                    const quality = getQualityLabel(channel.name);
                    const url = `${channel.provider.baseURL}/live/${channel.provider.username}/${channel.provider.password}/${channel.stream_id}.ts`;
                    console.log(`Stream URL for grouped TV (${quality || 'unknown'}):`, url);
                    return {
                        url,
                        name: quality 
                            ? `[${channel.provider.domainName}] Watch ${quality}` 
                            : `[${channel.provider.domainName}] Watch Now`,
                        behaviorHints: { notWebReady: true }
                    };
                });
            } else {
                const idPrefix = parts[0] + ':';
                const streamID = parts[1];
                const provider = config.providers.find(p => p.idPrefix === idPrefix) || config.primary;
                
                const url = `${provider.baseURL}/live/${provider.username}/${provider.password}/${streamID}.ts`;
                console.log('Stream URL for TV:', url);
                stream = [{
                    url,
                    name: `[${provider.domainName}] Watch Now`,
                    behaviorHints: { notWebReady: true }
                }];
            }
        } else {
            // Movies and series: route to owning provider, also search all others by name
            const idPrefix = parts[0] + ':';
            const streamID = parts[1];
            const owningProvider = config.providers.find(p => p.idPrefix === idPrefix) || config.primary;
            
            const primaryUrl = `${owningProvider.baseURL}/${type}/${owningProvider.username}/${owningProvider.password}/${streamID}.${extension}`;
            console.log(`Primary stream URL for VOD from ${owningProvider.domainName}:`, primaryUrl);
            stream.push({
                url: primaryUrl,
                name: `[${owningProvider.domainName}] Watch Now`
            });

            // Also search all other providers for the same title by name
            if (config.providers.length > 1) {
                try {
                    const action = type === "movie" ? "get_vod_streams" : "get_series";
                    const ownerStreams = await axios({
                        url: `${owningProvider.baseURL}/player_api.php`,
                        params: { username: owningProvider.username, password: owningProvider.password, action }
                    });
                    const ownerEntry = (ownerStreams.data || []).find(s => 
                        String(type === "series" ? s.series_id : s.stream_id) === String(streamID)
                    );

                    if (ownerEntry) {
                        const titleName = ownerEntry.name;
                        const normalizedTarget = titleName.toLowerCase().replace(/[^a-z0-9]/g, '');

                        await Promise.all(config.providers.map(async (provider) => {
                            if (provider.idPrefix === idPrefix) return;
                            try {
                                const response = await axios({
                                    url: `${provider.baseURL}/player_api.php`,
                                    params: { username: provider.username, password: provider.password, action }
                                });
                                const match = (response.data || []).find(s => 
                                    s.name.toLowerCase().replace(/[^a-z0-9]/g, '') === normalizedTarget
                                );
                                if (match) {
                                    const matchId = type === "series" ? match.series_id : match.stream_id;
                                    const url = `${provider.baseURL}/${type}/${provider.username}/${provider.password}/${matchId}.${extension}`;
                                    console.log(`Additional stream from provider ${provider.domainName}:`, url);
                                    stream.push({
                                        url,
                                        name: `[${provider.domainName}] Watch Now`
                                    });
                                }
                            } catch (error) {
                                console.error(`Error fetching streams from provider ${provider.domainName}:`, error);
                            }
                        }));
                    }
                } catch (error) {
                    console.error('Error fetching cross-provider streams:', error);
                }
            }
        }

        respond(res, { streams: stream });
    }
});

if (module.parent) {
    module.exports = app;
} else {
    app.listen(config.port, function () {
        console.log(config);
    });
}
