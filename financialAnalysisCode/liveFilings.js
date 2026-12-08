const filingsRSSEndpoint = 'https://cloudflareworkerproxy.gbertele.workers.dev/xbrlrss';
const filingsRefreshRate = 10000;

let activeFilingListeners = [];
let filingLog = [];
let lastCheckedTime = Infinity;

const getFilingItems = async () => {
    const response = await fetch(filingsRSSEndpoint);
    const xmlText = await response.text();

    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(xmlText, "text/xml");

    const data = xmlToJson(xmlDoc.documentElement);
    const items = data.channel.item.reverse();

    return items;
}

const getLatestFilingData = async () => {
    const items = await getFilingItems();

    let newItems = [];

    for(let i = 0; i < items.length; i++) {
        const item = items[i];
        if(new Date(item.pubDate) <= lastCheckedTime) continue;
        newItems.push(item);
    }


    if(newItems.length > 0 || lastCheckedTime > Date.now()) lastCheckedTime = Date.now();

    return newItems;
}

activeFilingListeners.push(console.log)


setInterval(async () => {
    if(activeFilingListeners.length == 0) return;
    const newItems = await getLatestFilingData();

    for(let item in newItems){
        for(let listener in activeFilingListeners){
            activeFilingListeners[listener](newItems[item]);
        }
    }

    return;
}, filingsRefreshRate)



function xmlToJson(node) {
    if (node.nodeType === Node.TEXT_NODE) {
        return node.nodeValue.trim();
    }

    const obj = {};

    if (node.attributes && node.attributes.length > 0) {
        obj["@attributes"] = {};
        for (const attr of node.attributes) {
            obj["@attributes"][attr.nodeName] = attr.nodeValue;
        }
    }

    for (const child of node.childNodes) {
        const childValue = xmlToJson(child);
        if (childValue === "") continue;

        if (child.nodeType === Node.TEXT_NODE && Object.keys(obj).length === 0) {
            return childValue;
        }

        const name = child.nodeName;
        if (obj[name] === undefined) {
            obj[name] = childValue;
        } else {


            if (!Array.isArray(obj[name])) {
                obj[name] = [obj[name]];
            }
            obj[name].push(childValue);
        }
    }

    return obj;
}

