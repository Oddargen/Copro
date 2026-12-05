// 3D repository galaxy. Three.js is imported lazily, only when this view opens.

import { h, clear, fmtNum, fmtBytes, debounce } from '../utils.js';
import { buildDisplayTree, extColor, extGroup } from '../tree.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export async function createGalaxy(container, store, actions) {
  const repo = store.repo;
  clear(container);

  const searchInput = h('input', {
    type: 'search', placeholder: 'Find a file in the galaxy…', spellcheck: 'false',
    'aria-label': 'Search nodes in the 3D galaxy',
  });
  const searchWrap = h('div', { class: 'search-field' },
    h('svg', { viewBox: '0 0 24 24', width: '13', height: '13', fill: 'none', stroke: 'currentColor', 'stroke-width': '2' },
      h('circle', { cx: '11', cy: '11', r: '7' }), h('path', { d: 'M20 20l-3.5-3.5' })),
    searchInput);

  const orbitBtn = h('button', { class: 'btn ghost small', type: 'button' }, 'Auto-orbit: off');
  const resetBtn = h('button', { class: 'btn ghost small', type: 'button' }, 'Reset view');
  const hint = h('span', { class: 'viz-hint' }, 'Drag to rotate · scroll to zoom · click a star to open it');

  const toolbar = h('div', { class: 'viz-toolbar' }, searchWrap, orbitBtn, resetBtn,
    h('span', { class: 'spacer' }), hint);

  const wrap = h('div', { class: 'galaxy-wrap' });
  const overlay = h('div', { class: 'galaxy-overlay' });
  const tooltip = h('div', { class: 'viz-tooltip hidden' });
  const legend = h('div', { class: 'galaxy-legend' });
  wrap.append(overlay, tooltip, legend);

  const root = h('div', { class: 'viz-wrap' }, toolbar, wrap);
  container.appendChild(root);

  const loading = h('div', { class: 'empty', style: { position: 'absolute', inset: '0', zIndex: '3' } },
    h('span', { class: 'spinner' }), 'Loading the 3D engine…');
  wrap.appendChild(loading);

  let THREE;
  let OrbitControls;
  try {
    THREE = await import('three');
    ({ OrbitControls } = await import('three/addons/controls/OrbitControls.js'));
  } catch {
    if (!container.isConnected) return { destroy() {} };
    loading.replaceChildren(
      h('p', {}, 'The 3D library could not be loaded.'),
      h('p', { class: 'muted small' }, 'The CDN may be blocked or you are offline. Mind map and tree views still work.'),
    );
    return { destroy() {} };
  }
  if (!container.isConnected) return { destroy() {} };
  loading.remove();

  // ---------------- build data
  const { tree } = buildDisplayTree(repo.root, {
    maxChildren: 9,
    maxNodes: 600,
    maxDepth: 9,
  });

  const rand = mulberry32(hashString(repo.full || 'repo'));
  const nodes = [];
  const edges = [];

  const rootPos = new THREE.Vector3(0, 0, 0);
  const walk = (node, pos, depth) => {
    const rec = {
      node, pos, depth,
      color: node.depth === 0 ? '#c4b5fd' : node.type === 'dir' ? '#38bdf8' : node.type === 'more' ? '#64748b' : extColor(node.ext),
      scale: node.depth === 0 ? 4.4 : node.type === 'dir' ? Math.min(4.2, 1.3 + Math.log2((node.fileCount || 0) + 1) * 0.55) : 1,
    };
    nodes.push(rec);
    for (const child of node.children) {
      const dir = new THREE.Vector3(rand() * 2 - 1, rand() * 2 - 1, rand() * 2 - 1);
      if (dir.lengthSq() < 0.0001) dir.set(0, 1, 0);
      dir.normalize();
      if (pos.lengthSq() > 1) dir.lerp(pos.clone().normalize(), 0.32).normalize();
      const distance = depth === 0 ? 26 + rand() * 8 : 10 + rand() * 9;
      const childPos = pos.clone().add(dir.multiplyScalar(distance));
      if (childPos.lengthSq() > 0.01) {
        childPos.add(childPos.clone().normalize().multiplyScalar(Math.min(5, 1 + depth * 0.6)));
      }
      edges.push([pos, childPos]);
      walk(child, childPos, depth + 1);
    }
  };
  walk(tree, rootPos, 0);

  const fileRecs = nodes.filter((n) => n.node.type !== 'dir' && n.node.type !== 'more');
  const dirRecs = nodes.filter((n) => n.node.type === 'dir');
  const moreRecs = nodes.filter((n) => n.node.type === 'more');

  // ---------------- renderer / scene
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    loading.remove();
    wrap.appendChild(h('div', { class: 'empty', style: { position: 'absolute', inset: '0' } },
      h('p', {}, 'WebGL is not available in this browser.'),
      h('p', { class: 'muted small' }, 'Try the mind map or tree view instead.')));
    return { destroy() {} };
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(wrap.clientWidth || 800, wrap.clientHeight || 500);
  renderer.domElement.className = 'galaxy-canvas';
  renderer.domElement.style.cursor = 'grab';
  wrap.insertBefore(renderer.domElement, wrap.firstChild);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(55, (wrap.clientWidth || 800) / (wrap.clientHeight || 500), 0.1, 4000);

  let maxRadius = 40;
  for (const rec of nodes) maxRadius = Math.max(maxRadius, rec.pos.length());
  const homePos = new THREE.Vector3(maxRadius * 0.75, maxRadius * 0.55, maxRadius * 1.5);
  camera.position.copy(homePos);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.rotateSpeed = 0.65;
  controls.zoomSpeed = 0.9;
  controls.minDistance = 6;
  controls.maxDistance = maxRadius * 5;
  controls.autoRotateSpeed = 0.45;
  controls.target.set(0, 0, 0);
  controls.update();

  scene.add(new THREE.AmbientLight(0xffffff, 1.35));
  scene.add(new THREE.HemisphereLight(0x9ec5ff, 0x1b2440, 1.15));
  const key = new THREE.DirectionalLight(0xffffff, 2.1);
  key.position.set(maxRadius, maxRadius, maxRadius);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xa78bfa, 1.1);
  rim.position.set(-maxRadius, -maxRadius, -maxRadius);
  scene.add(rim);

  // Star field
  const starCount = 700;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const r = maxRadius * (3 + rand() * 3.5);
    const theta = rand() * Math.PI * 2;
    const phi = Math.acos(2 * rand() - 1);
    starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPos[i * 3 + 1] = r * Math.cos(phi);
    starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({ color: 0x8fa8cc, size: 0.9, sizeAttenuation: true, transparent: true, opacity: 0.65 });
  const starField = new THREE.Points(starGeo, starMat);
  scene.add(starField);

  // Links
  const linkPositions = new Float32Array(edges.length * 6);
  edges.forEach(([a, b], i) => {
    linkPositions.set([a.x, a.y, a.z, b.x, b.y, b.z], i * 6);
  });
  const linkGeo = new THREE.BufferGeometry();
  linkGeo.setAttribute('position', new THREE.BufferAttribute(linkPositions, 3));
  const linkMat = new THREE.LineBasicMaterial({ color: 0x3c5170, transparent: true, opacity: 0.42 });
  const links = new THREE.LineSegments(linkGeo, linkMat);
  scene.add(links);

  // Directories as instanced spheres
  const dirGeo = new THREE.SphereGeometry(1, 18, 14);
  const dirMat = new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.15 });
  const dirMesh = new THREE.InstancedMesh(dirGeo, dirMat, dirRecs.length);
  dirMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  const dummy = new THREE.Object3D();
  const dirBaseColors = [];
  dirRecs.forEach((rec, i) => {
    dummy.position.copy(rec.pos);
    dummy.scale.setScalar(rec.scale);
    dummy.updateMatrix();
    dirMesh.setMatrixAt(i, dummy.matrix);
    const color = new THREE.Color(rec.color);
    dirBaseColors.push(color.clone());
    dirMesh.setColorAt(i, color);
  });
  dirMesh.instanceMatrix.needsUpdate = true;
  if (dirMesh.instanceColor) dirMesh.instanceColor.needsUpdate = true;
  scene.add(dirMesh);

  // Files as a point cloud
  const filePositions = new Float32Array(fileRecs.length * 3);
  const fileColors = new Float32Array(fileRecs.length * 3);
  const fileBaseColors = [];
  fileRecs.forEach((rec, i) => {
    filePositions.set([rec.pos.x, rec.pos.y, rec.pos.z], i * 3);
    const color = new THREE.Color(rec.color);
    const bright = color.clone().lerp(new THREE.Color('#ffffff'), 0.15);
    fileBaseColors.push(bright.clone());
    fileColors.set([bright.r, bright.g, bright.b], i * 3);
  });
  const fileGeo = new THREE.BufferGeometry();
  fileGeo.setAttribute('position', new THREE.BufferAttribute(filePositions, 3));
  fileGeo.setAttribute('color', new THREE.BufferAttribute(fileColors, 3));
  const fileMat = new THREE.PointsMaterial({
    size: 1.9, vertexColors: true, sizeAttenuation: true,
    transparent: true, opacity: 0.95, depthWrite: false,
  });
  const fileCloud = new THREE.Points(fileGeo, fileMat);
  scene.add(fileCloud);

  // Aggregate nodes
  const morePositions = new Float32Array(moreRecs.length * 3);
  moreRecs.forEach((rec, i) => morePositions.set([rec.pos.x, rec.pos.y, rec.pos.z], i * 3));
  const moreGeo = new THREE.BufferGeometry();
  moreGeo.setAttribute('position', new THREE.BufferAttribute(morePositions, 3));
  const moreMat = new THREE.PointsMaterial({ size: 2.6, color: 0x64748b, transparent: true, opacity: 0.6, sizeAttenuation: true });
  const moreCloud = new THREE.Points(moreGeo, moreMat);
  scene.add(moreCloud);

  // ---------------- overlay / legend
  overlay.append(
    h('span', { class: 'tag' }, `${fmtNum(nodes.length)} nodes`),
    h('span', { class: 'tag' }, `${fmtNum(dirRecs.length)} folders · ${fmtNum(fileRecs.length)} files`),
  );

  const groups = [
    ['code', '#818cf8', 'Code'],
    ['markup', '#38bdf8', 'Docs / markup'],
    ['style', '#f472b6', 'Styles'],
    ['data', '#34d399', 'Config / data'],
    ['image', '#a78bfa', 'Assets'],
    ['other', '#94a3b8', 'Other'],
  ];
  legend.append(h('div', { style: { color: 'var(--text)', marginBottom: '2px' } }, 'File types'));
  for (const [, color, label] of groups) {
    legend.appendChild(h('div', {}, h('i', { style: { background: color } }), label));
  }

  // ---------------- picking
  const raycaster = new THREE.Raycaster();
  raycaster.params.Points.threshold = 2.8;
  const pointer = new THREE.Vector2();
  let hovered = null;
  let autoRotate = false;

  function pick(clientX, clientY) {
    const rect = renderer.domElement.getBoundingClientRect();
    pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointer, camera);
    const hits = raycaster.intersectObjects([fileCloud, moreCloud, dirMesh], false);
    if (!hits.length) return null;
    const hit = hits[0];
    if (hit.object === fileCloud) return fileRecs[hit.index] || null;
    if (hit.object === moreCloud) return moreRecs[hit.index] || null;
    if (hit.object === dirMesh) return dirRecs[hit.instanceId] || null;
    return null;
  }

  function positionTooltip(clientX, clientY) {
    const rect = wrap.getBoundingClientRect();
    tooltip.style.left = `${clientX - rect.left}px`;
    tooltip.style.top = `${clientY - rect.top}px`;
  }

  function onPointerMove(e) {
    const rec = pick(e.clientX, e.clientY);
    if (!rec) {
      tooltip.classList.add('hidden');
      renderer.domElement.style.cursor = 'grab';
      hovered = null;
      return;
    }
    hovered = rec;
    renderer.domElement.style.cursor = 'pointer';
    tooltip.textContent = '';
    tooltip.appendChild(h('div', {}, rec.node.path || repo.name));
    tooltip.appendChild(h('div', { class: 'tt-meta' },
      rec.node.type === 'dir'
        ? `${fmtNum(rec.node.fileCount || 0)} files · ${fmtBytes(rec.node.totalSize || 0)}`
        : rec.node.type === 'more' ? 'collapsed branch' : `${fmtBytes(rec.node.size)} · ${rec.node.ext ? `.${rec.node.ext}` : 'no extension'}`));
    positionTooltip(e.clientX, e.clientY);
    tooltip.classList.remove('hidden');
  }

  function onClick(e) {
    const rec = pick(e.clientX, e.clientY);
    if (!rec) return;
    if (rec.node.type === 'more') return;
    if (rec.node.type === 'dir') {
      controls.target.copy(rec.pos);
      const dir = camera.position.clone().sub(rec.pos).normalize();
      camera.position.copy(rec.pos).add(dir.multiplyScalar(Math.max(24, rec.pos.length() * 0.9)));
      controls.update();
      return;
    }
    actions.openFile(rec.node.path);
  }

  renderer.domElement.addEventListener('pointermove', onPointerMove);
  renderer.domElement.addEventListener('click', onClick);

  // ---------------- search
  const applySearch = debounce((query) => {
    const q = query.trim().toLowerCase();
    const color = new THREE.Color();
    fileRecs.forEach((rec, i) => {
      const match = !q || rec.node.path.toLowerCase().includes(q);
      const base = fileBaseColors[i];
      if (!q) color.copy(base);
      else if (match) color.set('#fbbf24');
      else color.copy(base).multiplyScalar(0.16);
      fileGeo.attributes.color.setXYZ(i, color.r, color.g, color.b);
    });
    fileGeo.attributes.color.needsUpdate = true;

    dirRecs.forEach((rec, i) => {
      const match = !q || rec.node.path.toLowerCase().includes(q);
      if (!q) color.copy(dirBaseColors[i]);
      else if (match) color.set('#fbbf24');
      else color.copy(dirBaseColors[i]).multiplyScalar(0.22);
      dirMesh.setColorAt(i, color);
    });
    if (dirMesh.instanceColor) dirMesh.instanceColor.needsUpdate = true;
  }, 160);

  searchInput.addEventListener('input', () => applySearch(searchInput.value));

  // ---------------- controls / resize / loop
  orbitBtn.addEventListener('click', () => {
    autoRotate = !autoRotate;
    controls.autoRotate = autoRotate;
    orbitBtn.textContent = `Auto-orbit: ${autoRotate ? 'on' : 'off'}`;
  });
  resetBtn.addEventListener('click', () => {
    controls.target.set(0, 0, 0);
    camera.position.copy(homePos);
    controls.update();
  });

  let raf = 0;
  let disposed = false;
  function animate() {
    if (disposed) return;
    controls.update();
    renderer.render(scene, camera);
    raf = requestAnimationFrame(animate);
  }
  animate();

  const ro = new ResizeObserver(() => {
    const w = wrap.clientWidth;
    const hgt = wrap.clientHeight;
    if (!w || !hgt) return;
    renderer.setSize(w, hgt, false);
    camera.aspect = w / hgt;
    camera.updateProjectionMatrix();
  });
  ro.observe(wrap);

  const onVisibility = () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
    } else if (!raf && !disposed) {
      animate();
    }
  };
  document.addEventListener('visibilitychange', onVisibility);

  return {
    destroy() {
      disposed = true;
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('click', onClick);
      searchInput.removeEventListener('input', applySearch);
      controls.dispose();
      scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
      dirMesh.dispose?.();
      renderer.dispose();
      renderer.domElement.remove();
      root.remove();
    },
  };
}

export { extGroup };
