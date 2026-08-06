(function () {
  'use strict';

  // ---- 常數 ----
  const MIN_POINTS = 2;
  const MAX_POINTS = 5;
  const DEFAULT_CENTER = [25.0478, 121.5170]; // 台北車站附近
  const DEFAULT_ZOOM = 13;

  // ---- 狀態 ----
  // points: [{ latlng: L.LatLng, marker: L.Marker, label: string, name: string }]
  const points = [];
  let centerMarker = null;
  let walkableMarker = null;
  let fairMarker = null;

  // ---- 地圖初始化 ----
  const map = L.map('map').setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  // 底圖圖磚：CARTO Voyager（免金鑰、彩色現代風格，資料仍源自 OpenStreetMap）
  // 若日後想換回其他圖磚，只需替換這裡的 URL 與 attribution
  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    maxZoom: 19,
    subdomains: 'abcd',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>'
  }).addTo(map);

  // ---- DOM 參照 ----
  const searchInput = document.getElementById('search-input');
  const searchBtn = document.getElementById('search-btn');
  const statusEl = document.getElementById('status');
  const candidateListEl = document.getElementById('candidate-list');
  const countNumEl = document.getElementById('count-num');
  const pointListEl = document.getElementById('point-list');
  const calcBtn = document.getElementById('calc-btn');
  const clearBtn = document.getElementById('clear-btn');
  const centerResultEl = document.getElementById('center-result');
  const centerCoordEl = document.getElementById('center-coord');
  const walkableRowEl = document.getElementById('walkable-row');
  const walkableCoordEl = document.getElementById('walkable-coord');
  const walkableNoteEl = document.getElementById('walkable-note');
  const fairRowEl = document.getElementById('fair-row');
  const fairCoordEl = document.getElementById('fair-coord');
  const fairNoteEl = document.getElementById('fair-note');

  function pointLabel(index) {
    // 0 -> A, 1 -> B, ...
    return String.fromCharCode(65 + index);
  }

  function setStatus(msg, isError) {
    statusEl.textContent = msg || '';
    statusEl.classList.toggle('error', !!isError);
  }

  function makePointIcon(label) {
    return L.divIcon({
      className: 'leaflet-div-icon point-marker',
      html: label,
      iconSize: [26, 26],
      iconAnchor: [13, 13]
    });
  }

  function makeCenterIcon() {
    return L.divIcon({
      className: 'leaflet-div-icon center-marker',
      iconSize: [18, 18],
      iconAnchor: [9, 9]
    });
  }

  function makeWalkableIcon() {
    return L.divIcon({
      className: 'leaflet-div-icon walkable-marker',
      iconSize: [18, 18],
      iconAnchor: [9, 9]
    });
  }

  function makeFairIcon() {
    return L.divIcon({
      className: 'leaflet-div-icon fair-marker',
      iconSize: [18, 18],
      iconAnchor: [9, 9]
    });
  }

  // ---- F3 數量限制 + 新增點的共用邏輯 ----
  function addPoint(latlng, name) {
    if (points.length >= MAX_POINTS) {
      setStatus(`已達上限 ${MAX_POINTS} 個地點，無法再新增。`, true);
      return false;
    }
    const index = points.length;
    const label = pointLabel(index);
    const marker = L.marker(latlng, { icon: makePointIcon(label), draggable: false }).addTo(map);
    // 用 DOM 節點（而非字串）傳入 bindTooltip：Leaflet 對字串內容會用 innerHTML 解析，
    // 而 name 來自 Nominatim（OpenStreetMap 社群可自由編輯的地名），屬不可信文字，
    // 傳節點可避免被當成 HTML 標籤解析、造成 XSS。
    const tooltipEl = document.createElement('span');
    tooltipEl.textContent = name ? `${label}：${name}` : `${label}`;
    marker.bindTooltip(tooltipEl, { permanent: false });

    points.push({ latlng: latlng, marker: marker, label: label, name: name || '' });
    refreshUI();
    return true;
  }

  function removePointAt(idx) {
    const p = points[idx];
    if (!p) return;
    map.removeLayer(p.marker);
    points.splice(idx, 1);
    // 重新標號 A, B, C...
    points.forEach((pt, i) => {
      pt.label = pointLabel(i);
      pt.marker.setIcon(makePointIcon(pt.label));
      const tooltipEl = document.createElement('span');
      tooltipEl.textContent = pt.name ? `${pt.label}：${pt.name}` : `${pt.label}`;
      pt.marker.setTooltipContent(tooltipEl);
    });
    clearCenterMarker();
    refreshUI();
  }

  function clearCenterMarker() {
    if (centerMarker) {
      map.removeLayer(centerMarker);
      centerMarker = null;
    }
    if (walkableMarker) {
      map.removeLayer(walkableMarker);
      walkableMarker = null;
    }
    if (fairMarker) {
      map.removeLayer(fairMarker);
      fairMarker = null;
    }
    centerResultEl.classList.remove('show');
    walkableRowEl.classList.remove('show');
    fairRowEl.classList.remove('show');
  }

  // ---- F1 地圖點擊設點 ----
  map.on('click', function (e) {
    if (points.length >= MAX_POINTS) {
      setStatus(`已達上限 ${MAX_POINTS} 個地點，無法再新增。`, true);
      return;
    }
    setStatus('');
    addPoint(e.latlng, '');
  });

  // ---- F2 地名搜尋設點（Nominatim） ----
  let searching = false;

  // options.countrycodes: 例如 'tw'，限制/偏好的國家代碼
  // options.viewbox: 目前地圖可視範圍，用來做「就近優先」的軟性偏好（不加 bounded 就不會硬性排除範圍外的結果）
  async function 搜尋地點(關鍵字, options) {
    options = options || {};
    const params = new URLSearchParams({
      q: 關鍵字,
      format: 'json',
      limit: '5',
      'accept-language': 'zh-TW'
    });
    if (options.countrycodes) params.set('countrycodes', options.countrycodes);
    if (options.viewbox) params.set('viewbox', options.viewbox);
    const url = `https://nominatim.openstreetmap.org/search?${params.toString()}`;
    const res = await fetch(url, {
      headers: { 'Accept': 'application/json' }
    });
    if (!res.ok) throw new Error('查詢服務發生錯誤');
    const data = await res.json();
    return data; // 陣列，可能為空
  }

  // 取得目前地圖可視範圍的 viewbox 字串（Nominatim 格式：左,上,右,下 = 西經,北緯,東經,南緯）
  function currentViewbox() {
    const b = map.getBounds();
    return `${b.getWest()},${b.getNorth()},${b.getEast()},${b.getSouth()}`;
  }

  function showCandidates(results) {
    candidateListEl.innerHTML = '';
    if (!results || results.length === 0) {
      candidateListEl.classList.remove('show');
      return;
    }
    results.forEach(item => {
      const div = document.createElement('div');
      div.className = 'candidate-item';
      div.textContent = item.display_name;
      div.addEventListener('click', function () {
        const latlng = L.latLng(parseFloat(item.lat), parseFloat(item.lon));
        const ok = addPoint(latlng, item.display_name.split(',')[0]);
        if (ok) {
          map.setView(latlng, Math.max(map.getZoom(), 15));
          setStatus(`已新增地點：${item.display_name.split(',')[0]}`);
        }
        candidateListEl.classList.remove('show');
        candidateListEl.innerHTML = '';
        searchInput.value = '';
      });
      candidateListEl.appendChild(div);
    });
    candidateListEl.classList.add('show');
  }

  async function handleSearch() {
    const keyword = searchInput.value.trim();
    if (!keyword) {
      setStatus('請輸入要搜尋的地名。', true);
      return;
    }
    if (points.length >= MAX_POINTS) {
      setStatus(`已達上限 ${MAX_POINTS} 個地點，無法再新增。`, true);
      return;
    }
    if (searching) return; // 避免高頻連續呼叫 Nominatim
    searching = true;
    searchBtn.disabled = true;
    setStatus('搜尋中…（優先比對台灣範圍）');
    candidateListEl.classList.remove('show');
    try {
      // 第一階段：限縮台灣範圍 + 以目前地圖可視範圍做就近偏好，優先找出鄰近、相關的地點
      let results = await 搜尋地點(keyword, {
        countrycodes: 'tw',
        viewbox: currentViewbox()
      });

      // 第二階段：查無結果時，退回不限國家／範圍的全球搜尋
      if (!results || results.length === 0) {
        setStatus('台灣範圍查無結果，改用全球範圍重新搜尋…');
        results = await 搜尋地點(keyword);
      }

      if (!results || results.length === 0) {
        setStatus(`查無「${keyword}」的地點，請換個關鍵字試試。`, true);
        return;
      }
      if (results.length === 1) {
        const item = results[0];
        const latlng = L.latLng(parseFloat(item.lat), parseFloat(item.lon));
        const ok = addPoint(latlng, item.display_name.split(',')[0]);
        if (ok) {
          map.setView(latlng, Math.max(map.getZoom(), 15));
          setStatus(`已新增地點：${item.display_name.split(',')[0]}`);
          searchInput.value = '';
        }
      } else {
        setStatus(`找到 ${results.length} 筆結果，請從清單中選擇：`);
        showCandidates(results);
      }
    } catch (err) {
      console.error(err);
      setStatus('搜尋失敗，請稍後再試。', true);
    } finally {
      searching = false;
      searchBtn.disabled = false;
    }
  }

  searchBtn.addEventListener('click', handleSearch);
  searchInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSearch();
    }
  });

  // ---- F4 計算中心點 ----
  function 取中心點(pts) {
    const n = pts.length;
    const lat = pts.reduce((sum, p) => sum + p.lat, 0) / n;
    const lng = pts.reduce((sum, p) => sum + p.lng, 0) / n;
    return L.latLng(lat, lng);
  }

  // ---- 延伸功能：離幾何中心最近、實際可行走的座標 ----
  // 透過 OSRM 公共示範伺服器的 /nearest 服務，把座標「吸附」到最近的路網上（步行 profile）。
  // 免金鑰、免費，但屬公共示範伺服器，僅適合個人／小型專案的使用量。
  async function 取最近可行走點(latlng) {
    const url = `https://router.project-osrm.org/nearest/v1/foot/${latlng.lng},${latlng.lat}?number=1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('路網查詢服務發生錯誤');
    const data = await res.json();
    if (data.code !== 'Ok' || !data.waypoints || data.waypoints.length === 0) {
      return null;
    }
    const wp = data.waypoints[0];
    return {
      latlng: L.latLng(wp.location[1], wp.location[0]),
      distance: wp.distance, // 公尺，離原始幾何中心的距離
      name: wp.name || ''
    };
  }

  // ---- 延伸功能：路徑公平中心點 ----
  // 幾何中心（座標平均）不保證每個人走路距離相近；這裡在中心點附近生成一批候選點，
  // 透過 OSRM 的 /table 服務一次算出「每個地點到每個候選點」的實際步行距離矩陣，
  // 選出「最遠那個人走最少」（minimax）的候選點，藉此降低路徑上的不公平。

  function haversineMeters(a, b) {
    const R = 6371000;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  }

  function offsetLatLng(latlng, dNorthMeters, dEastMeters) {
    const dLat = dNorthMeters / 111320;
    const dLng = dEastMeters / (111320 * Math.cos(latlng.lat * Math.PI / 180));
    return L.latLng(latlng.lat + dLat, latlng.lng + dLng);
  }

  // 以中心點為圓心，在兩圈半徑上各生成 8 個候選點，加上中心點本身共 17 個候選
  function generateFairCandidates(center, radiusMeters) {
    const candidates = [center];
    const ringRadii = [radiusMeters * 0.5, radiusMeters];
    const ringPoints = 8;
    ringRadii.forEach(r => {
      for (let k = 0; k < ringPoints; k++) {
        const angle = (2 * Math.PI / ringPoints) * k;
        candidates.push(offsetLatLng(center, r * Math.cos(angle), r * Math.sin(angle)));
      }
    });
    return candidates;
  }

  async function 尋找路徑公平點(originalPoints, center) {
    // 候選搜尋半徑：依原始點群分散程度自動調整，並限制在合理範圍內
    const maxSpread = Math.max(...originalPoints.map(p => haversineMeters(center, p)));
    const radius = Math.min(Math.max(maxSpread * 0.6, 80), 1000);
    const candidates = generateFairCandidates(center, radius);

    const coordsArr = originalPoints.concat(candidates);
    const coordsStr = coordsArr.map(p => `${p.lng},${p.lat}`).join(';');
    const n = originalPoints.length;
    const m = candidates.length;
    const sources = originalPoints.map((_, i) => i).join(';');
    const destinations = candidates.map((_, i) => n + i).join(';');
    const url = `https://router.project-osrm.org/table/v1/foot/${coordsStr}?sources=${sources}&destinations=${destinations}&annotations=distance`;

    const res = await fetch(url);
    if (!res.ok) throw new Error('路徑矩陣查詢服務發生錯誤');
    const data = await res.json();
    if (data.code !== 'Ok' || !data.distances) return null;

    let bestIdx = -1;
    let bestMax = Infinity;
    for (let j = 0; j < m; j++) {
      let maxD = -Infinity;
      let valid = true;
      for (let i = 0; i < n; i++) {
        const d = data.distances[i][j];
        if (d === null || d === undefined) { valid = false; break; }
        if (d > maxD) maxD = d;
      }
      if (!valid) continue;
      if (maxD < bestMax) {
        bestMax = maxD;
        bestIdx = j;
      }
    }
    if (bestIdx === -1) return null;

    // 把選出的候選格點吸附到最近可行走的路網位置，避免候選點卡在建築物裡
    const rawCandidate = candidates[bestIdx];
    let finalLatLng = rawCandidate;
    try {
      const snapped = await 取最近可行走點(rawCandidate);
      if (snapped) finalLatLng = snapped.latlng;
    } catch (e) {
      // 吸附失敗就直接用候選格點座標，不中斷整體流程
      console.error(e);
    }

    return { latlng: finalLatLng, maxDistance: bestMax };
  }

  async function calcCenter() {
    if (points.length < MIN_POINTS) {
      setStatus(`至少需要 ${MIN_POINTS} 個地點才能計算中心點。`, true);
      return;
    }
    const latlngs = points.map(p => p.latlng);
    const center = 取中心點(latlngs);

    clearCenterMarker();
    centerMarker = L.marker(center, { icon: makeCenterIcon() }).addTo(map);
    centerMarker.bindTooltip('幾何中心', { permanent: false });

    centerCoordEl.textContent = `緯度 ${center.lat.toFixed(6)}, 經度 ${center.lng.toFixed(6)}`;
    centerResultEl.classList.add('show');

    // 讓地圖視野涵蓋所有點與中心點
    const bounds = L.latLngBounds(latlngs.concat([center]));
    map.fitBounds(bounds, { padding: [40, 40] });

    setStatus(`已計算 ${points.length} 個地點的幾何中心，查詢最近可行走地點中…`);

    try {
      const walkable = await 取最近可行走點(center);
      if (walkable) {
        walkableMarker = L.marker(walkable.latlng, { icon: makeWalkableIcon() }).addTo(map);
        const tooltipEl = document.createElement('span');
        tooltipEl.textContent = walkable.name ? `最近可行走中心點：${walkable.name}` : '最近可行走中心點';
        walkableMarker.bindTooltip(tooltipEl, { permanent: false });

        walkableCoordEl.textContent = `緯度 ${walkable.latlng.lat.toFixed(6)}, 經度 ${walkable.latlng.lng.toFixed(6)}`;
        walkableNoteEl.textContent = walkable.name
          ? `位於「${walkable.name}」，距離幾何中心約 ${Math.round(walkable.distance)} 公尺。`
          : `距離幾何中心約 ${Math.round(walkable.distance)} 公尺。`;
        walkableRowEl.classList.add('show');

        const boundsWithWalkable = L.latLngBounds(latlngs.concat([center, walkable.latlng]));
        map.fitBounds(boundsWithWalkable, { padding: [40, 40] });

        setStatus(`已計算 ${points.length} 個地點的幾何中心，並找到最近可行走的中心點，正在尋找路徑公平中心點…`);
      } else {
        setStatus(`已計算 ${points.length} 個地點的幾何中心（查無鄰近可行走路網，僅顯示幾何中心），正在尋找路徑公平中心點…`);
      }
    } catch (err) {
      console.error(err);
      setStatus(`已計算 ${points.length} 個地點的幾何中心（可行走地點查詢失敗，僅顯示幾何中心），正在尋找路徑公平中心點…`, true);
    }

    try {
      const fair = await 尋找路徑公平點(latlngs, center);
      if (fair) {
        fairMarker = L.marker(fair.latlng, { icon: makeFairIcon() }).addTo(map);
        fairMarker.bindTooltip('路徑公平中心點', { permanent: false });

        fairCoordEl.textContent = `緯度 ${fair.latlng.lat.toFixed(6)}, 經度 ${fair.latlng.lng.toFixed(6)}`;
        fairNoteEl.textContent = `此點讓所有地點中，走路最遠的人約走 ${Math.round(fair.maxDistance)} 公尺，比幾何中心更能平衡各點的步行距離。`;
        fairRowEl.classList.add('show');

        const boundsWithFair = L.latLngBounds(latlngs.concat([center, fair.latlng]));
        map.fitBounds(boundsWithFair, { padding: [40, 40] });

        setStatus(`已計算 ${points.length} 個地點的幾何中心，並找到最近可行走與路徑公平的中心點。`);
      } else {
        setStatus(`已計算幾何中心，但查無合適的路徑公平候選點，僅顯示幾何中心（與可行走中心點，若有）。`);
      }
    } catch (err) {
      console.error(err);
      setStatus(`路徑公平中心點查詢失敗，僅顯示幾何中心（與可行走中心點，若有）。`, true);
    }
  }

  calcBtn.addEventListener('click', calcCenter);

  // ---- F6 清除重設 ----
  function clearAll() {
    points.forEach(p => map.removeLayer(p.marker));
    points.length = 0;
    clearCenterMarker();
    candidateListEl.classList.remove('show');
    candidateListEl.innerHTML = '';
    searchInput.value = '';
    setStatus('已清除所有地點，重新開始。');
    refreshUI();
    map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  }

  clearBtn.addEventListener('click', clearAll);

  // ---- UI 更新 ----
  function refreshUI() {
    countNumEl.textContent = points.length;
    calcBtn.disabled = points.length < MIN_POINTS;

    pointListEl.innerHTML = '';
    points.forEach((p, idx) => {
      const li = document.createElement('li');

      const labelSpan = document.createElement('span');
      labelSpan.className = 'label';
      labelSpan.textContent = p.label;

      const coordSpan = document.createElement('span');
      coordSpan.className = 'coord';
      const nameText = p.name ? `${p.name} ` : '';
      coordSpan.textContent = `${nameText}(${p.latlng.lat.toFixed(5)}, ${p.latlng.lng.toFixed(5)})`;
      coordSpan.title = coordSpan.textContent;

      const removeBtn = document.createElement('button');
      removeBtn.className = 'remove-btn';
      removeBtn.textContent = '✕';
      removeBtn.title = '移除此地點';
      removeBtn.addEventListener('click', function () {
        removePointAt(idx);
      });

      li.appendChild(labelSpan);
      li.appendChild(coordSpan);
      li.appendChild(removeBtn);
      pointListEl.appendChild(li);
    });
  }

  refreshUI();
})();
