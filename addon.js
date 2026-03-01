const axios = require('axios').default;
const { handleChannelRequest, getEpgInfoBatch } = require('./tvGuide');

axios.defaults.headers.get["content-type"] = "application/json";
axios.defaults.timeout = 60000
axios.defaults.method = "GET"

const QUALITY_SUFFIXES = /\s+(UHD|FHD|HD|SD)$/i;

// Strips common IPTV channel name prefixes before the actual channel name.
// Handles all real-world patterns seen across providers:
//   'UK HD : BBC One'          (word(s) + space-colon-space)
//   'UK HD: TNT Sports Extra'  (word(s) + colon no space)
//   'USA : NBC 9 Denver'       (country + colon)
//   'UK| BBC One'              (word(s) + pipe)
//   'UK SPORTS| Sky Sports 1'  (multi-word + pipe)
//   '[UK] BBC One'             (bracket wrapped)
//   '(UK) BBC One'             (paren wrapped)
//   '\u{1F1EC}\u{1F1E7} BBC One'  (emoji flag)
// Safe for names with no prefix - they pass through unchanged.
const CHANNEL_PREFIX = /^(?:[\u{1F1E0}-\u{1F1FF}]{2}\s+|[\[\(][^\]\)]{1,20}[\]\)]\s*|[^:|]{1,20}\s*[:|]\s*)/u;

function getBaseName(name) {
    const stripped = name.replace(CHANNEL_PREFIX, '').replace(QUALITY_SUFFIXES, '').trim();
    // If stripping produced empty string, name had no content after prefix - keep original minus quality
    return stripped || name.replace(QUALITY_SUFFIXES, '').trim();
}

function getQualityLabel(name) {
    const match = name.match(QUALITY_SUFFIXES);
    return match ? match[1].toUpperCase() : '';
}

function encodeGroupId(baseName) {
    return Buffer.from(baseName).toString('base64').replace(/=/g, '');
}

function decodeGroupId(encoded) {
    const padded = encoded + '=='.slice((encoded.length % 4) || 4);
    return Buffer.from(padded, 'base64').toString('utf8');
}

function normalizeChannelName(name) {
    return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function getUserData(userConf) {
    let retrievedData, url, obj = {}
    try {
        retrievedData = JSON.parse(Buffer.from(userConf, 'base64').toString())      
    } catch (error) {
        return "error while parsing url"
    }
    
    if (typeof retrievedData === "object" && retrievedData.providers && Array.isArray(retrievedData.providers)) {
        return parseMultipleProviders(retrievedData.providers);
    }
    
    const singleProvider = parseSingleProvider(retrievedData);
    if (singleProvider) {
        return { providers: [{ ...singleProvider, providerIndex: 0 }], primary: singleProvider };
    }
    
    return {};
}

function parseSingleProvider(retrievedData) {
    let domainName, baseURL, idPrefix

    if (typeof retrievedData === "object" && !Array.isArray(retrievedData)) {
        domainName = retrievedData.BaseURL?.split("/")[2]?.split(":")[0] || "unknown"
        baseURL = retrievedData.BaseURL
        idPrefix = domainName.charAt(0) + domainName.substr(Math.ceil(domainName.length / 2 - 1), domainName.length % 2 === 0 ? 2 : 1) + domainName.charAt(domainName.length - 1) + ":";
        
        return {
            baseURL,
            domainName,
            idPrefix,
            username: retrievedData.username,
            password: retrievedData.password,
            timezone: retrievedData.timezone || 'UTC',
            allowedCategories: retrievedData.allowedCategories || [],
            providerIndex: 0
        };
    } else if (typeof retrievedData === "string" && retrievedData.includes("http")) {
        url = retrievedData
        
        const queryString = url.split('?')[1] || "unknown"
        baseURL = url.split('/')[0] + "//" + url.split('?')[0].split('/')[2] || "unknown"
        
        domainName = url.split("?")[0].split("/")[2].split(":")[0] || "unknown"
        idPrefix = domainName.charAt(0) + domainName.substr(Math.ceil(domainName.length / 2 - 1), domainName.length % 2 === 0 ? 2 : 1) + domainName.charAt(domainName.length - 1) + ":";
        
        if (queryString === undefined) { return null; }
        if (baseURL === undefined) { return null; }
        
        const urlParams = new URLSearchParams(queryString);
        const entries = urlParams.entries();
        obj = { baseURL, domainName, idPrefix, providerIndex: 0, allowedCategories: [] };
        
        for (const entry of entries) {
            obj[entry[0]] = entry[1];
        }
        
        obj.timezone = obj.timezone || 'UTC';
        return obj;
    }
    
    return null;
}

function parseMultipleProviders(providersArray) {
    const providers = providersArray.map((p, index) => {
        const domainName = p.BaseURL?.split("/")[2]?.split(":")[0] || "unknown"
        const baseURL = p.BaseURL
        const idPrefix = domainName.charAt(0) + domainName.substr(Math.ceil(domainName.length / 2 - 1), domainName.length % 2 === 0 ? 2 : 1) + domainName.charAt(domainName.length - 1) + ":";
        
        return {
            baseURL,
            domainName,
            idPrefix,
            username: p.username,
            password: p.password,
            timezone: p.timezone || 'UTC',
            allowedCategories: p.allowedCategories || [],
            providerIndex: index
        };
    }).filter(p => p.baseURL && p.username && p.password);

    return {
        providers,
        primary: providers[0] || null
    };
}

async function getManifest(url) {
    const config = getUserData(url)
    
    if (!config.primary) {
        return { error: "No valid provider configuration" };
    }
    
    const obj = config.primary;

    let vod
    try {
        vod = await axios({ url: `${obj.baseURL}/player_api.php?username=${obj.username}&password=${obj.password}&action=get_vod_categories` })
    } catch (error) {
        return { error }
    }
    const vodJSON = vod.data

    let movieCatalog = []
    if (vod.status === 200) {
        vodJSON.forEach(i => {
            movieCatalog.push(i.category_name);
        });
    }

    let series
    try {
        series = await axios({ url: `${obj.baseURL}/player_api.php?username=${obj.username}&password=${obj.password}&action=get_series_categories` })
    } catch (error) {
        return { error }
    }

    let seriesCatalog = []
    if (series.status === 200) {
        series.data.forEach(i => {
            seriesCatalog.push(i.category_name);
        });
    }

    let live
    try {
        live = await axios({ url: `${obj.baseURL}/player_api.php?username=${obj.username}&password=${obj.password}&action=get_live_categories` })
    } catch (error) {
        return { error }
    }

    let liveCatalog = []
    if (live.status === 200) {
        live.data.forEach(i => {
            liveCatalog.push(i.category_name);
        });
    }

    // Filter live categories to only the ones the user selected.
    // If allowedCategories is empty, show all (default behaviour).
    const allowedCategories = obj.allowedCategories || [];
    if (allowedCategories.length > 0) {
        liveCatalog = liveCatalog.filter(cat => allowedCategories.includes(cat));
    }

    const providerCount = config.providers.length;
    const manifest = {
        id: `org.community.${obj.domainName}` || "org.community.youriptv",
        version: "2.0.0",
        name: providerCount > 1 ? `${obj.domainName} IPTV (+${providerCount - 1} more)` : obj.domainName + " IPTV" || "Your IPTV",
        description: providerCount > 1 
            ? `Access to ${providerCount} IPTV providers merged into one addon!`
            : `You will access to your ${obj.domainName} IPTV with this addon!`,
        idPrefixes: config.providers.map(p => p.idPrefix).concat(["tt"]),
        catalogs: [
            {
                id: `${obj.idPrefix}movie`,
                name: obj.domainName || "Your IPTV",
                type: "movie",
                extra: [{ name: "genre", options: movieCatalog }, { name: "search" }],
            },
            {
                id: `${obj.idPrefix}series`,
                name: obj.domainName || "Your IPTV",
                type: "series",
                extra: [{ name: "genre", options: seriesCatalog }, { name: "search" }],
            },
            {
                id: `${obj.idPrefix}tv`,
                name: obj.domainName || "Your IPTV",
                type: "tv",
                extra: [{ name: "genre", options: liveCatalog }],
            }
        ],
        resources: ["catalog", "meta", "stream"],
        types: ["movie", "series", "tv"],
        behaviorHints: {
            configurable: true,
            configurationRequired: false,
            epgSupported: true
        },
    }

    return manifest
}

function getValidUrl(url) {
    try {
        const urlObj = new URL(url);
        return urlObj.protocol.startsWith('http') ? url : '';
    } catch {
        return '';
    }
}

async function fetchAllCategories(config, type) {
    const action = type === "movie" ? "get_vod_categories" 
                 : type === "series" ? "get_series_categories" 
                 : "get_live_categories";
    
    const results = await Promise.all(config.providers.map(async (provider) => {
        try {
            const response = await axios({
                url: `${provider.baseURL}/player_api.php?username=${provider.username}&password=${provider.password}&action=${action}`
            });
            return { provider, categories: response.data || [], success: true };
        } catch (error) {
            return { provider, categories: [], success: false };
        }
    }));
    
    return results;
}

async function fetchAllStreams(config, type, categoryId = null, filterPrimaryOnly = false) {
    const action = type === "movie" ? "get_vod_streams" 
                 : type === "series" ? "get_series" 
                 : "get_live_streams";
    
    const results = await Promise.all(config.providers.map(async (provider, index) => {
        const shouldFilterByCategory = categoryId && type === "tv" && index === 0;
        const params = shouldFilterByCategory ? { category_id: categoryId } : {};
        
        try {
            const response = await axios({
                url: `${provider.baseURL}/player_api.php`,
                params: { username: provider.username, password: provider.password, action, ...params }
            });
            return { provider, streams: response.data || [], success: true };
        } catch (error) {
            return { provider, streams: [], success: false };
        }
    }));
    
    return results;
}

async function getCatalog(url, type, genre, search) {
    const config = getUserData(url);
    
    if (!config.primary) {
        return [];
    }

    let providerCategoryIds = [];
    
    if (type === "movie" || type === "series") {
        const categoryResults = await Promise.all(config.providers.map(async (provider) => {
            const action = type === "movie" ? "get_vod_categories" : "get_series_categories";
            try {
                const response = await axios({
                    url: `${provider.baseURL}/player_api.php`,
                    params: { username: provider.username, password: provider.password, action }
                });
                return { provider, categories: response.data || [], success: true };
            } catch (error) {
                return { provider, categories: [], success: false };
            }
        }));

        providerCategoryIds = categoryResults.map(result => {
            if (!result.success) return { provider: result.provider, categoryId: null };
            const category = result.categories.find(c => c.category_name === genre);
            return { provider: result.provider, categoryId: category?.category_id || null };
        });
    } else {
        // TV: for category filtering, check if this genre is allowed for the primary provider
        const allowedCategories = config.primary.allowedCategories || [];
        
        // If the requested genre is not in the allowed list (and there is an allowed list), return empty
        if (allowedCategories.length > 0 && genre && !allowedCategories.includes(genre)) {
            return [];
        }

        let getCategoryID;
        try {
            getCategoryID = await axios({ url: `${config.primary.baseURL}/player_api.php?username=${config.primary.username}&password=${config.primary.password}&action=get_live_categories` });
        } catch (error) {
            return [];
        }

        let catID;
        getCategoryID.data.forEach(i => {
            if (i.category_name === genre) catID = i.category_id;
        });
        providerCategoryIds = [{ provider: config.primary, categoryId: catID }];
    }

    const allProviderStreams = await Promise.all(config.providers.map(async (provider, index) => {
        const action = type === "movie" ? "get_vod_streams" 
                     : type === "series" ? "get_series" 
                     : "get_live_streams";
        
        const providerCategory = providerCategoryIds.find(pc => pc.provider.providerIndex === index);
        const categoryId = providerCategory?.categoryId;
        const shouldFilterByCategory = categoryId && (type === "tv" ? index === 0 : true);
        const params = shouldFilterByCategory ? { category_id: categoryId } : {};

        try {
            const response = await axios({
                url: `${provider.baseURL}/player_api.php`,
                params: { username: provider.username, password: provider.password, action, ...params }
            });
            return { provider, streams: response.data || [], success: true };
        } catch (error) {
            return { provider, streams: [], success: false };
        }
    }));

    let metas = [];

    if (type === "tv") {
        const channelMap = new Map();
        const primaryResult = allProviderStreams.find(r => r.provider.providerIndex === 0);
        
        if (primaryResult && primaryResult.success) {
            primaryResult.streams.forEach(stream => {
                const baseName = getBaseName(stream.name);
                const normalizedName = normalizeChannelName(baseName);
                if (!channelMap.has(normalizedName)) {
                    channelMap.set(normalizedName, { baseName, channels: [], primaryProvider: primaryResult.provider });
                }
                channelMap.get(normalizedName).channels.push({ ...stream, provider: primaryResult.provider, providerIndex: 0 });
            });
        }
        
        for (const { provider, streams, success } of allProviderStreams) {
            if (!success || provider.providerIndex === 0) continue;
            streams.forEach(stream => {
                const normalizedName = normalizeChannelName(getBaseName(stream.name));
                if (channelMap.has(normalizedName)) {
                    channelMap.get(normalizedName).channels.push({ ...stream, provider, providerIndex: provider.providerIndex });
                }
            });
        }

        const representativeChannels = [];
        channelMap.forEach((entry) => {
            const { baseName, channels } = entry;
            const qualityOrder = ['UHD', 'FHD', 'HD', 'SD', ''];
            channels.sort((a, b) => {
                const aQ = qualityOrder.indexOf(getQualityLabel(a.name));
                const bQ = qualityOrder.indexOf(getQualityLabel(b.name));
                return (aQ === -1 ? 99 : aQ) - (bQ === -1 ? 99 : bQ);
            });
            representativeChannels.push({ representative: channels[0], baseName, count: channels.length });
        });

        const channelIds = representativeChannels
            .filter(({ representative }) => representative.epg_channel_id)
            .map(({ representative }) => ({ stream_id: representative.stream_id, epg_channel_id: representative.epg_channel_id }));

        let epgInfo;
        try {
            epgInfo = await getEpgInfoBatch(channelIds, config.primary.baseURL, config.primary.username, config.primary.password, config.primary.timezone);
        } catch (error) {
            console.error('Error fetching EPG info:', error);
        }

        representativeChannels.forEach(({ representative: i, baseName, count }) => {
            const groupId = config.primary.idPrefix + 'grp:' + encodeGroupId(baseName);
            let poster = getValidUrl(i.stream_icon);
            let meta = { id: groupId, type, name: baseName, poster, posterShape: "square" };

            if (epgInfo && epgInfo[i.stream_id]) {
                const currentProgram = epgInfo[i.stream_id].currentProgram;
                const nextProgram = epgInfo[i.stream_id].nextProgram;
                let description = '';
                if (count > 1) description += `Available in ${count} quality options\n\n`;
                if (currentProgram) description += `Now: ${currentProgram.title}\n${currentProgram.start} - ${currentProgram.description}\n`;
                if (nextProgram) description += `\nNext: ${nextProgram.title}\n${nextProgram.start} - ${nextProgram.description}`;
                meta.description = description;
            } else {
                meta.description = count > 1 ? `Available in ${count} quality options` : "No program information available";
            }

            metas.push(meta);
        });
    } else {
        // Movies and series: one entry per provider per title
        const allMetasMap = new Map();
        
        for (const { provider, streams, success } of allProviderStreams) {
            if (!success || !streams) continue;
            
            streams.forEach(i => {
                let id, name = i.name, poster, posterShape, imdbRating;

                if (type === "series") {
                    id = provider.idPrefix + i.series_id || "";
                    poster = getValidUrl(i.cover);
                    imdbRating = i.rating || "";
                    posterShape = "poster";
                } else if (type === "movie") {
                    id = provider.idPrefix + i.stream_id || "";
                    poster = getValidUrl(i.stream_icon);
                    imdbRating = i.rating || "";
                    posterShape = "poster";
                }

                const mapKey = provider.idPrefix + (type === "series" ? i.series_id : i.stream_id);
                if (!allMetasMap.has(mapKey)) {
                    allMetasMap.set(mapKey, { id, type, name, poster, posterShape, imdbRating });
                }
            });
        }

        metas = Array.from(allMetasMap.values());
    }

    if (search) {
        const normalizedSearch = search.toLowerCase();
        metas = metas.filter(m => m.name && m.name.toLowerCase().includes(normalizedSearch));
    }

    return metas;
}

async function getVodStreamsFromAllProviders(config, type, streamName) {
    const action = type === "movie" ? "get_vod_streams" : "get_series";
    const results = [];

    await Promise.all(config.providers.map(async (provider) => {
        try {
            const response = await axios({
                url: `${provider.baseURL}/player_api.php`,
                params: { username: provider.username, password: provider.password, action }
            });
            const streams = response.data || [];
            const normalizedTarget = streamName.toLowerCase().replace(/[^a-z0-9]/g, '');
            const match = streams.find(s => s.name.toLowerCase().replace(/[^a-z0-9]/g, '') === normalizedTarget);
            if (match) {
                results.push({ provider, streamId: type === "series" ? match.series_id : match.stream_id });
            }
        } catch (error) {
            console.error(`Error searching streams from provider ${provider.domainName}:`, error);
        }
    }));

    return results;
}

async function getGroupedChannels(config, baseName) {
    const normalizedName = normalizeChannelName(baseName);
    const allChannels = [];
    
    for (const provider of config.providers) {
        try {
            const response = await axios({
                url: `${provider.baseURL}/player_api.php`,
                params: { username: provider.username, password: provider.password, action: 'get_live_streams' }
            });
            
            const matchingChannels = response.data.filter(i => 
                normalizeChannelName(getBaseName(i.name)) === normalizedName
            );
            
            matchingChannels.forEach(channel => {
                allChannels.push({ ...channel, provider, providerIndex: provider.providerIndex });
            });
        } catch (error) {
            console.error(`Error fetching live streams from provider ${provider.domainName}:`, error);
        }
    }
    
    return allChannels;
}

async function getMeta(url, type, id) {
    const config = getUserData(url);

    if (type === "tv") {
        const parts = id.split(':');
        const isGroup = parts.length >= 3 && parts[1] === 'grp';
        const background = "https://www.stremio.com/website/wallpapers/stremio-wallpaper-5.jpg";

        if (isGroup) {
            const encodedName = parts.slice(2).join(':');
            const baseName = decodeGroupId(encodedName);
            const channels = await getGroupedChannels(config, baseName);

            if (!channels.length) return {};

            const qualityOrder = ['UHD', 'FHD', 'HD', 'SD', ''];
            channels.sort((a, b) => {
                const aQ = qualityOrder.indexOf(getQualityLabel(a.name));
                const bQ = qualityOrder.indexOf(getQualityLabel(b.name));
                return (aQ === -1 ? 99 : aQ) - (bQ === -1 ? 99 : bQ);
            });

            const representative = channels[0];
            const logo = getValidUrl(representative.stream_icon) || null;
            const groupId = config.primary.idPrefix + 'grp:' + encodeGroupId(baseName);

            let description = '';
            const providerGroups = {};
            channels.forEach(ch => {
                const key = ch.provider.domainName;
                if (!providerGroups[key]) providerGroups[key] = [];
                providerGroups[key].push(ch);
            });
            description += `Available in ${channels.length} stream(s) from ${Object.keys(providerGroups).length} provider(s)\n\n`;
            
            for (const channel of channels) {
                if (channel.epg_channel_id) {
                    try {
                        const epgInfo = await handleChannelRequest(
                            channel.epg_channel_id, 
                            channel.provider.baseURL, 
                            channel.provider.username, 
                            channel.provider.password, 
                            channel.provider.timezone
                        );
                        if (epgInfo && epgInfo.currentProgram) {
                            description = `Now: ${epgInfo.currentProgram.title}\n${epgInfo.currentProgram.start} - ${epgInfo.currentProgram.stop}\n${epgInfo.currentProgram.description || ''}\n\n`;
                            if (epgInfo.nextProgram) {
                                description += `Next: ${epgInfo.nextProgram.title}\n${epgInfo.nextProgram.start} - ${epgInfo.nextProgram.stop}\n${epgInfo.nextProgram.description || ''}`;
                            }
                            break;
                        }
                    } catch (error) {
                        console.error('Error fetching EPG info:', error);
                    }
                }
            }
            
            if (!description.includes('Now:')) {
                description = "No program information available";
            }

            return {
                id: groupId,
                name: baseName,
                type,
                background,
                logo,
                poster: logo,
                posterShape: "square",
                description,
                genres: ["Live TV"]
            };
        }

        const streamID = parts[1];
        const idPrefix = parts[0] + ':';
        const provider = config.providers.find(p => p.idPrefix === idPrefix) || config.primary;
        
        let getMetaResult;
        try {
            getMetaResult = await axios({
                url: `${provider.baseURL}/player_api.php`,
                params: { username: provider.username, password: provider.password, action: 'get_live_streams' }
            });
        } catch (error) {
            console.error('Error fetching metadata:', error);
            return {};
        }

        const channelInfo = getMetaResult.data.find(i => Number(i.stream_id) === Number(streamID));
        if (!channelInfo) return {};

        const logo = channelInfo.stream_icon || null;
        let description = '';
        try {
            const epgInfo = await handleChannelRequest(channelInfo.epg_channel_id, provider.baseURL, provider.username, provider.password, provider.timezone);
            if (epgInfo && epgInfo.currentProgram) {
                description = `Now: ${epgInfo.currentProgram.title}\n${epgInfo.currentProgram.start} - ${epgInfo.currentProgram.stop}\n${epgInfo.currentProgram.description || ''}\n\n`;
                if (epgInfo.nextProgram) {
                    description += `Next: ${epgInfo.nextProgram.title}\n${epgInfo.nextProgram.start} - ${epgInfo.nextProgram.stop}\n${epgInfo.nextProgram.description || ''}`;
                }
            } else {
                description = "No program information available";
            }
        } catch (error) {
            console.error('Error fetching EPG info:', error);
            description = "Error fetching program information";
        }

        return {
            id: provider.idPrefix + channelInfo.stream_id,
            name: channelInfo.name || "",
            type,
            background,
            logo,
            poster: logo,
            posterShape: "square",
            description,
            genres: ["Live TV"]
        };
    }

    const parts = id.split(':');
    const idPrefix = parts[0] + ':';
    const streamID = parts[1];
    
    const provider = config.providers.find(p => p.idPrefix === idPrefix) || config.primary;

    let action = type === "movie" ? "get_vod_info" : type === "series" ? "get_series_info" : "error";
    let requestID = type === "movie" ? "vod_id" : type === "series" ? "series_id" : "error";

    let params = { username: provider.username, password: provider.password, action, [requestID]: streamID };

    let getMetaResult;
    try {
        getMetaResult = await axios({ url: `${provider.baseURL}/player_api.php`, params });
    } catch (error) {
        console.error('Error fetching metadata:', error);
        return {};
    }

    let meta = {};

    if (type === "movie" || type === "series") {
        if (!getMetaResult.data || !getMetaResult.data.info) {
            console.error('Unexpected response structure:', getMetaResult.data);
            return {};
        }
        meta = {
            id: provider.idPrefix + streamID || "",
            type,
            name: getMetaResult.data.info.name || "",
            poster: getMetaResult.data.info.cover_big || "",
            background: (getMetaResult.data.info.backdrop_path && getMetaResult.data.info.backdrop_path[0]) || "https://www.stremio.com/website/wallpapers/stremio-wallpaper-5.jpg",
            description: getMetaResult.data.info.description || "",
            releaseInfo: getMetaResult.data.info.releaseDate || getMetaResult.data.info.releasedate || ""
        };
        if (meta.releaseInfo) {
            meta.releaseInfo = String(meta.releaseInfo.split("-")[0]);
        }
    }

    if (type === "series") {
        let videos = [];
        const seasons = Object.keys(getMetaResult.data.episodes || {});
        seasons.forEach(season => {
            (getMetaResult.data.episodes[season] || []).forEach(episode => {
                let id = provider.idPrefix + episode.id || "";
                let title = episode.title || "";
                let season = episode.season || null;
                let episodeNo = episode.episode_num || null;
                let overview = episode.plot || "";
                let thumbnail = episode.info?.movie_image || null;
                let released = episode.info?.releasedate ? new Date(episode.info.releasedate) : null;
                let container_extension = episode.container_extension || "mp4";
                let streams = [{
                    name: provider.domainName,
                    description: title,
                    url: `${provider.baseURL}/series/${provider.username}/${provider.password}/${episode.id}.${container_extension}`,
                }];
                videos.push({ id, title, season, episode: episodeNo, overview, thumbnail, released, streams });
            });
        });
        meta.name = getMetaResult.data.info?.name || "";
        meta.videos = videos;
    } else if (type === "movie") {
        meta.imdbRating = getMetaResult.data.info?.rating || "";
    }

    return meta;
}

module.exports = { getUserData, getManifest, getCatalog, getMeta, getGroupedChannels, getVodStreamsFromAllProviders, getBaseName, getQualityLabel, encodeGroupId, decodeGroupId };
