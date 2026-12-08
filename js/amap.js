import { AMAP_JS_KEY, AMAP_SECURITY_CODE } from './config.js';
import { gcj02ToWgs84 } from './map.js';

let loadPromise = null;
let pluginPromise = null;

export function hasAMapKey() {
  return !!(AMAP_JS_KEY && AMAP_SECURITY_CODE);
}

function loadAMap() {
  if (window.AMap) return Promise.resolve(window.AMap);
  if (loadPromise) return loadPromise;

  loadPromise = new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('高德 JS API 加载超时'));
    }, 9000);

    try {
      window._AMapSecurityConfig = { securityJsCode: AMAP_SECURITY_CODE };
    } catch (err) {
      // ignore
    }
    const script = document.createElement('script');
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(AMAP_JS_KEY)}`;
    script.async = true;
    script.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (window.AMap) resolve(window.AMap);
      else reject(new Error('高德 JS API 没有加载成功'));
    };
    script.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error('高德 JS API 请求失败'));
    };
    document.head.appendChild(script);
  });
  loadPromise.catch(() => { loadPromise = null; });
  return loadPromise;
}

function loadPlaceSearch() {
  if (pluginPromise) return pluginPromise;
  pluginPromise = loadAMap().then((AMap) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('高德 POI 插件加载超时')), 9000);
    AMap.plugin(['AMap.PlaceSearch'], () => {
      clearTimeout(timer);
      resolve(AMap);
    });
  }));
  pluginPromise.catch(() => { pluginPromise = null; });
  return pluginPromise;
}

export async function searchAMap(keyword, { city = '武汉' } = {}) {
  if (!hasAMapKey()) return null;
  const AMap = await loadPlaceSearch();

  const placeSearch = new AMap.PlaceSearch({
    city,
    citylimit: true,
    pageSize: 10,
    pageIndex: 1,
    extensions: 'all',
  });

  const data = await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('高德 POI 搜索超时'));
    }, 9000);
    placeSearch.search(keyword, (status, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (status === 'complete') {
        resolve(result);
      } else if (status === 'no_data') {
        resolve({ poiList: { pois: [] } });
      } else {
        reject(new Error((result && result.info) || '高德搜索失败'));
      }
    });
  });

  const pois = (data.poiList && data.poiList.pois) || [];
  return pois.map((poi) => {
    const lng = Number(poi.location && poi.location.lng);
    const lat = Number(poi.location && poi.location.lat);
    const [wLat, wLon] = Number.isFinite(lat) && Number.isFinite(lng)
      ? gcj02ToWgs84(lat, lng)
      : [NaN, NaN];
    const address = [poi.pname, poi.cityname, poi.adname, poi.address]
      .filter(Boolean)
      .join(' ');
    return {
      name: poi.name || '未命名地点',
      address: (address || poi.address || '').slice(0, 200),
      lat: wLat,
      lon: wLon,
      source: 'amap',
    };
  }).filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lon));
}
