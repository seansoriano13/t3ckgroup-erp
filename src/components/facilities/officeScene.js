import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { wallPieces } from "@/utils/officeMap";

// The scale model (#1816). It draws what the layouts hold: nothing here places a room, a wall or a thing.

const WALL_HEIGHT = 8.5;
/** How far a floor is lifted above the one under it when they are shown together. */
const FLOOR_GAP = 74;
const LIFT_MS = 520;
/** Space kept around the building in view, in layout units. */
const MARGIN = 10;

// Material colours of the model; `status` is the floor of a room.
const COLOURS = {
  light: {
    slab: 0xe3dfe6, wall: 0xffffff, cap: 0x4a4653, wood: 0xd9b48a, white: 0xf1eff4, seat: 0x7c7a85, sofa: 0x9a94a8,
    dark: 0x3c393f, plant: 0x5f9c74, pot: 0xc9bfae, glass: 0x8fa6b8, box: 0xc9a377, car: 0xd0cdd7,
    status: { clean: 0xbfe3cd, not_yet: 0xf7f5f9, needs_cleaning: 0xffd877, skipped: 0xcfc9da, not_due: 0xe2dfe6 },
  },
  dark: {
    slab: 0x323035, wall: 0x6f6d78, cap: 0xeeeef0, wood: 0x9c7850, white: 0x8b8894, seat: 0x49474e, sofa: 0x625f69,
    dark: 0x1a191b, plant: 0x3d7a55, pot: 0x7a7062, glass: 0x54697a, box: 0x8a6d4a, car: 0x7c7a85,
    status: { clean: 0x23804f, not_yet: 0x45424a, needs_cleaning: 0xd99a10, skipped: 0x5a5466, not_due: 0x38353b },
  },
};

const VEHICLES = ["car", "truck", "van", "pickup"];
/** Things placed by one point; the rest need a width and depth too. */
const POINTS = ["chair", "plant", "round", "toilet", "sink"];

/** The floor, walls and furniture of one layout as a group centred on `cx`, `cz`. */
function buildFloor({ floor, layout }, { mat, cx, cz, roomMaterial, picks }) {
  const group = new T.Group();
  const add = (geometry, material, x, y, z, { cast = true, rotation } = {}) => {
    const mesh = new T.Mesh(geometry, typeof material === "string" ? mat(material) : material);
    mesh.position.set(x - cx, y, z - cz);
    mesh.castShadow = cast;
    mesh.receiveShadow = true;
    if (rotation) mesh.rotation.set(...rotation);
    group.add(mesh);
    return mesh;
  };
  // A box by its corner x, z, its width and depth, and its foot y and height.
  const box = (material, x, z, w, d, y, h, radius = 0, options) =>
    add(
      radius ? new RoundedBoxGeometry(w, h, d, 3, Math.min(radius, w / 2.01, h / 2.01, d / 2.01)) : new T.BoxGeometry(w, h, d),
      material, x + w / 2, y + h / 2, z + d / 2, options,
    );
  const cylinder = (material, x, z, r, y, h, top = r) => add(new T.CylinderGeometry(top, r, h, 28), material, x, y + h / 2, z);
  const wall = ([x, z, w, d]) => {
    box("wall", x, z, w, d, 0, WALL_HEIGHT);
    box("cap", x, z, w, d, WALL_HEIGHT, 0.22, 0, { cast: false });
  };

  for (const [x, z, w, d] of layout.ground) box("slab", x - 0.7, z - 0.7, w + 1.4, d + 1.4, -2, 2);
  for (const room of layout.rooms) {
    const material = roomMaterial(`${floor}/${room.key}`);
    const plate = box(material, room.x + 0.25, room.y + 0.25, room.w - 0.5, room.h - 0.5, 0, 0.16, 0, { cast: false });
    plate.userData.id = `${floor}/${room.key}`;
    picks.push(plate);
  }
  wallPieces(layout.walls).forEach(wall);
  layout.columns.forEach(wall);

  for (const [hinge, leaf] of layout.doors) {
    const dx = leaf[0] - hinge[0];
    const dz = leaf[1] - hinge[1];
    const colour = Math.hypot(dx, dz) > 12 ? "seat" : "wood";
    if (Math.abs(dz) > Math.abs(dx)) box(colour, hinge[0] - 0.25, Math.min(hinge[1], leaf[1]), 0.5, Math.abs(dz), 0.2, WALL_HEIGHT - 1.6);
    else box(colour, Math.min(hinge[0], leaf[0]), hinge[1] - 0.25, Math.abs(dx), 0.5, 0.2, WALL_HEIGHT - 1.6);
  }
  for (const [x1, z1, x2] of layout.rails) {
    const from = Math.min(x1, x2);
    const length = Math.abs(x2 - x1);
    box("cap", from, z1 - 0.15, length, 0.3, 4.2, 0.3);
    for (let i = 0; i <= 10; i++) box("cap", from + (i * (length - 0.3)) / 10, z1 - 0.12, 0.24, 0.24, 0, 4.2);
  }
  for (const [x1, z1, , z2] of layout.dashed) {
    for (let z = z1 + 1; z < z2; z += 4) box("white", x1 - 0.3, z, 0.6, 2.2, 0.02, 0.12, 0, { cast: false });
  }
  for (const [x, z, w, d] of layout.stairs) {
    const steps = 9;
    // On the ground floor the flight climbs towards the far end; above, towards the near one.
    for (let i = 0; i < steps; i++) box("white", x, z + (d * i) / steps, w, d / steps - 0.05, 0.1, 0.75 * (floor === 1 ? steps - i : i + 1));
  }
  if (layout.ladder) {
    const [x, z, w, d] = layout.ladder;
    for (let i = 0; i < 7; i++) box("seat", x, z + (i * d) / 7, w, 0.35, -1.5, 0.35);
  }

  const half = layout.size[1] / 2;
  for (const [type, x, z, w, d] of layout.items) {
    if (!POINTS.includes(type) && !(w > 0 && d > 0)) continue;
    switch (type) {
      case "chair":
        box("seat", x - 1.2, z - 1.2, 2.4, 2.4, 1.5, 0.6, 0.28);
        cylinder("dark", x, z, 0.25, 0.1, 1.5);
        cylinder("dark", x, z, 0.95, 0.1, 0.25);
        break;
      case "plant":
        cylinder("pot", x, z, 0.85, 0.1, 1.8, 1.15);
        for (let i = 0; i < 7; i++) {
          const a = i * 2.4;
          const leaves = add(new T.IcosahedronGeometry(1.05 + 0.25 * (i % 3), 1), "plant", x + Math.cos(a) * 0.95, 3 + (i % 4) * 0.75, z + Math.sin(a) * 0.95);
          leaves.scale.y = 1.25;
        }
        break;
      case "round":
        cylinder("wood", x, z, 2.2, 2.7, 0.35);
        cylinder("dark", x, z, 0.25, 0.1, 2.6);
        for (const [a, b] of [[0, -3], [0, 3], [-3, 0], [3, 0]]) cylinder("seat", x + a, z + b, 0.95, 1.3, 0.5);
        break;
      case "toilet":
        box("white", x, z, 3, 1.2, 0.1, 3, 0.25);
        cylinder("white", x + 1.5, z + 2.3, 0.9, 0.1, 1.7, 1.25);
        break;
      case "sink":
        box("white", x, z, 3, 2.4, 0.1, 3, 0.2);
        cylinder("glass", x + 1.5, z + 1.3, 0.75, 3.05, 0.12);
        break;
      case "desk":
      case "table": {
        const height = type === "desk" ? 2.9 : 1.8;
        box("wood", x, z, w, d, height, 0.4, 0.15);
        for (const [a, b] of [[0.3, 0.3], [w - 0.7, 0.3], [0.3, d - 0.7], [w - 0.7, d - 0.7]]) box("dark", x + a, z + b, 0.4, 0.4, 0.1, height);
        if (type !== "desk") break;
        if (d > w) {
          box("dark", x + w * 0.42, z + d / 2 - 1.6, 0.25, 3.2, 3.7, 1.9, 0.1);
          box("dark", x + w * 0.35, z + d / 2 - 0.5, 0.8, 1, 3.3, 0.45);
        } else {
          box("dark", x + w / 2 - 1.6, z + d * 0.42, 3.2, 0.25, 3.7, 1.9, 0.1);
          box("dark", x + w / 2 - 0.5, z + d * 0.35, 1, 0.8, 3.3, 0.45);
        }
        break;
      }
      case "ctable":
        box("wood", x, z, w, d, 2.8, 0.5, 0.24);
        box("dark", x + w * 0.2, z + d * 0.35, w * 0.12, d * 0.3, 0.1, 2.7);
        box("dark", x + w * 0.68, z + d * 0.35, w * 0.12, d * 0.3, 0.1, 2.7);
        break;
      case "sofa":
        box("sofa", x, z, w, d, 0.3, 1.6, 0.5);
        // The back stands on the side towards the outer wall.
        box("sofa", x, z + (z > half ? d - 1.2 : 0), w, 1.2, 0.3, 3.4, 0.5);
        box("sofa", x, z, 1.2, d, 0.3, 2.5, 0.5);
        box("sofa", x + w - 1.2, z, 1.2, d, 0.3, 2.5, 0.5);
        break;
      case "counter":
        box("white", x, z, w, d, 0.1, 3, 0.1);
        box("wood", x - 0.1, z - 0.1, w + 0.2, d + 0.2, 3.1, 0.3);
        if (d > w) box("dark", x + 0.8, z + d * 0.25, w - 1.6, 2.2, 3.36, 0.1);
        else box("dark", x + w * 0.2, z + 0.7, 2.4, d - 1.4, 3.36, 0.1);
        break;
      case "fridge":
        box("white", x, z, w, d, 0.1, 6.6, 0.3);
        break;
      case "washer":
        box("white", x, z, w, d, 0.1, 4, 0.35);
        add(new T.CylinderGeometry(1.25, 1.25, 0.15, 28), "glass", x + w + 0.02, 2.1, z + d / 2, { cast: false, rotation: [0, 0, Math.PI / 2] });
        break;
      case "gen":
        box("seat", x, z, w, d, 0.1, 5, 0.3);
        for (let i = 0; i < 6; i++) box("dark", x + w * 0.4 + i, z + 0.8, 0.4, d - 1.6, 5.1, 0.12);
        cylinder("dark", x + 2, z + d / 2, 0.6, 5, 2);
        break;
      case "shelf":
      case "locker":
        box("white", x, z, w, d, 0.1, 6, 0.1);
        box("wood", x - 0.05, z - 0.05, w + 0.1, d + 0.1, 6.1, 0.25);
        break;
      case "rack":
        for (const h of [0.3, 3, 5.6]) box("seat", x, z, w, d, h, 0.2);
        for (let i = 0; i < 4; i++) [0.5, 3.2].forEach((h, j) => box("box", x + 0.5 + (i * w) / 4, z + 0.5, w / 4 - 1, d - 1, h, 1.5 + ((i + j) % 3) * 0.35));
        for (const [a, b] of [[0, 0], [w - 0.3, 0], [0, d - 0.3], [w - 0.3, d - 0.3]]) box("dark", x + a, z + b, 0.3, 0.3, 0.1, 6);
        break;
      case "box":
        box("box", x, z, w, d, 0.1, 3, 0.1);
        break;
      case "screen":
        box("dark", x, z, w, d, 2.6, 4.4, 0.1);
        break;
      case "bay":
        box("white", x, z, w, 0.35, 0.02, 0.1, 0, { cast: false });
        box("white", x, z + d, w, 0.35, 0.02, 0.1, 0, { cast: false });
        break;
      default:
        // A type this code does not know is left out.
        if (!VEHICLES.includes(type)) break;
        for (const a of [w * 0.2, w * 0.8]) {
          for (const b of [0.7, d - 0.7]) add(new T.CylinderGeometry(1.15, 1.15, 0.8, 20), "dark", x + a, 1.2, z + b, { rotation: [Math.PI / 2, 0, 0] });
        }
        if (type === "car") {
          box("car", x, z, w, d, 1, 2.6, 1.1);
          box("glass", x + w * 0.14, z + 0.9, w * 0.56, d - 1.8, 3.2, 2, 0.9);
          box("car", x + w * 0.22, z + 1.1, w * 0.38, d - 2.2, 5, 0.45, 0.2);
        } else if (type === "truck") {
          box("white", x, z, w * 0.72, d, 1.6, 7, 0.25);
          box("car", x + w * 0.75, z + 0.4, w * 0.25, d - 0.8, 1.1, 5.2, 0.9);
          box("glass", x + w * 0.88, z + 1.2, w * 0.1, d - 2.4, 4, 1.9, 0.5);
        } else if (type === "van") {
          box("white", x, z, w, d, 1.2, 6.4, 0.7);
        } else {
          box("car", x, z, w, d, 1, 1.9, 0.7);
          box("car", x, z, w * 0.42, 0.6, 2.6, 1.3, 0.2);
          box("car", x, z + d - 0.6, w * 0.42, 0.6, 2.6, 1.3, 0.2);
          box("car", x, z, 0.6, d, 2.6, 1.3, 0.2);
          box("glass", x + w * 0.44, z + 0.8, w * 0.26, d - 1.6, 2.6, 2.6, 0.8);
        }
    }
  }
  return group;
}

/**
 * The model in `host`. `floors` are `{ floor, layout }`, lowest first. It draws only when something
 * changes, and calls `onFrame` after each frame and `onPick(areaId)` for a clicked room.
 */
export function createOfficeModel(host, { floors, onPick, onFrame }) {
  const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFShadowMap;
  host.append(renderer.domElement);

  const [width, depth] = floors[0].layout.size;
  const cx = width / 2;
  const cz = depth / 2;
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-90, 90, 60, -60, -400, 900);
  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, { enableDamping: false, minPolarAngle: 0.35, maxPolarAngle: 1.12, minZoom: 0.7, maxZoom: 3.5 });

  const hemisphere = new T.HemisphereLight(0xffffff, 0xd8d2de, 2);
  const sun = new T.DirectionalLight(0xffffff, 2.1);
  sun.position.set(-95, 150, 75);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  Object.assign(sun.shadow, { radius: 5, bias: -0.0004, normalBias: 0.25 });
  Object.assign(sun.shadow.camera, { left: -120, right: 120, top: 120, bottom: -120, near: 1, far: 420 });
  scene.add(hemisphere, sun, sun.target);

  const shadow = new T.ShadowMaterial({ opacity: 0.16 });
  const ground = new T.Mesh(new T.PlaneGeometry(700, 700), shadow);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -2.05;
  ground.receiveShadow = true;
  scene.add(ground);

  const materials = {};
  const mat = (name) =>
    (materials[name] ||= new T.MeshStandardMaterial({ roughness: name === "glass" ? 0.25 : 0.85, metalness: 0 }));
  const roomMaterials = new Map();
  const roomMaterial = (id) => {
    const material = new T.MeshStandardMaterial({ roughness: 0.9 });
    roomMaterials.set(id, material);
    return material;
  };
  const picks = [];
  const groups = floors.map((f) => buildFloor(f, { mat, cx, cz, roomMaterial, picks }));
  scene.add(...groups);

  let view = floors[0].floor;
  let painted = { dark: false, rooms: new Map(), selectedId: null };
  let hovered = null;
  let frame = 0;
  let timer = 0;
  let lift = 0;
  let needW = 1;
  let needH = 1;
  // An open gate can stand past the building's edge.
  const east = Math.max(width, ...floors.flatMap((f) => f.layout.doors.map(([, leaf]) => leaf[0])));

  const render = () => {
    frame = 0;
    timer = 0;
    renderer.render(scene, camera);
    onFrame();
  };
  // A hidden tab gets no animation frames.
  const draw = () => {
    if (frame || timer) return;
    if (document.hidden) timer = setTimeout(render, 0);
    else frame = requestAnimationFrame(render);
  };

  const tint = () => {
    const { dark, rooms, selectedId } = painted;
    const colours = dark ? COLOURS.dark : COLOURS.light;
    for (const name in materials) materials[name].color.setHex(colours[name]);
    hemisphere.intensity = dark ? 1.5 : 1.75;
    hemisphere.groundColor.setHex(dark ? 0x2b292d : 0xd8d2de);
    sun.intensity = dark ? 1.7 : 1.75;
    shadow.opacity = dark ? 0.45 : 0.16;
    for (const [id, material] of roomMaterials) {
      const entry = rooms.get(id);
      material.color.setHex(colours.status[entry?.status ?? "not_due"]);
      const chosen = !!entry && entry.areaId === selectedId;
      const over = id === hovered;
      material.emissive.setHex(chosen || over ? material.color.getHex() : 0);
      material.emissiveIntensity = chosen ? 0.32 : over ? 0.16 : 0;
    }
    draw();
  };

  const fit = () => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, h);
    const scale = Math.max(needW / w, needH / h);
    Object.assign(camera, { left: (-w * scale) / 2, right: (w * scale) / 2, top: (h * scale) / 2, bottom: (-h * scale) / 2 });
    camera.updateProjectionMatrix();
    draw();
  };

  const home = () => {
    const all = view === "all";
    const top = WALL_HEIGHT + (all ? FLOOR_GAP * (floors.length - 1) : 0);
    controls.target.set(east / 2 - cx, top / 2, 0);
    const turn = 0.42;
    const tilt = all ? 1.02 : 0.78;
    const distance = 260;
    camera.position.set(
      controls.target.x + distance * Math.sin(tilt) * Math.sin(turn),
      controls.target.y + distance * Math.cos(tilt),
      distance * Math.sin(tilt) * Math.cos(turn),
    );
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.update();
    // The building's box as the camera sees it, plus room for a label at the edge.
    const [across, down] = [Math.sin(turn), Math.cos(turn)];
    needW = east * down + depth * across + MARGIN;
    needH = (east * across + depth * down) * Math.cos(tilt) + top * Math.sin(tilt) + MARGIN;
    fit();
  };

  const setView = (next, quick) => {
    view = next;
    // A lifted floor would throw its shadow over the one below.
    sun.castShadow = view !== "all";
    groups.forEach((group, i) => (group.visible = view === "all" || floors[i].floor === view));
    home();
    tint();
    cancelAnimationFrame(lift);
    const from = groups.map((g) => g.position.y);
    const to = groups.map((_, i) => (view === "all" ? i * FLOOR_GAP : 0));
    const settle = (k) => {
      groups.forEach((g, i) => (g.position.y = from[i] + (to[i] - from[i]) * k));
      draw();
    };
    if (quick || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      settle(1);
      return;
    }
    const start = performance.now();
    const step = (now) => {
      const k = Math.min(1, Math.max(0, now - start) / LIFT_MS);
      settle(1 - (1 - k) ** 4);
      if (k < 1) lift = requestAnimationFrame(step);
    };
    lift = requestAnimationFrame(step);
  };

  // Picking: only rooms tied to an area answer.
  const ray = new T.Raycaster();
  const pointer = new T.Vector2();
  const hit = (event) => {
    const bounds = renderer.domElement.getBoundingClientRect();
    pointer.set(((event.clientX - bounds.left) / bounds.width) * 2 - 1, 1 - ((event.clientY - bounds.top) / bounds.height) * 2);
    ray.setFromCamera(pointer, camera);
    const [first] = ray.intersectObjects(picks.filter((p) => p.parent.visible && painted.rooms.get(p.userData.id)));
    return first?.object.userData.id ?? null;
  };
  let down = null;
  const canvas = renderer.domElement;
  canvas.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
  canvas.addEventListener("pointerup", (e) => {
    // A drag turns the model; only a click chooses.
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5) {
      const id = hit(e);
      if (id) onPick(painted.rooms.get(id).areaId);
    }
    down = null;
  });
  canvas.addEventListener("pointermove", (e) => {
    if (e.buttons) return;
    const id = hit(e);
    if (id === hovered) return;
    hovered = id;
    canvas.style.cursor = id ? "pointer" : "";
    tint();
  });
  controls.addEventListener("change", draw);
  const resize = new ResizeObserver(fit);
  resize.observe(host);

  const point = new T.Vector3();
  const direction = new T.Vector3();
  /** Whether a floor lifted above covers this place on floor `i`. */
  const covered = (i, x, z) => {
    if (view !== "all") return false;
    camera.getWorldDirection(direction);
    return groups.slice(i + 1).some((above) => {
      const rise = above.position.y - groups[i].position.y;
      if (rise < 5) return false;
      const k = rise / -direction.y;
      const px = x - direction.x * k;
      const pz = z - direction.z * k;
      return px > -3 && px < width + 3 && pz > -12 && pz < depth + 3;
    });
  };

  return {
    setView,
    home,
    paint(next) {
      painted = next;
      tint();
    },
    zoom(by) {
      camera.zoom = Math.min(3.5, Math.max(0.7, camera.zoom * by));
      camera.updateProjectionMatrix();
      draw();
    },
    /** Where a room's label goes on the stage, and how big the room is there. */
    project(floor, [x, z], w, d) {
      const i = floors.findIndex((f) => f.floor === floor);
      point.set(x - cx, groups[i].position.y + 0.2, z - cz).project(camera);
      const unit = (camera.right - camera.left) / camera.zoom / host.clientWidth;
      return {
        hidden: covered(i, x, z),
        x: ((point.x + 1) / 2) * host.clientWidth,
        y: ((1 - point.y) / 2) * host.clientHeight,
        w: w / unit,
        h: (d / unit) * 0.7,
      };
    },
    dispose() {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(lift);
      clearTimeout(timer);
      resize.disconnect();
      controls.dispose();
      scene.traverse((object) => object.geometry?.dispose());
      for (const material of [shadow, ...Object.values(materials), ...roomMaterials.values()]) material.dispose();
      sun.shadow.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
