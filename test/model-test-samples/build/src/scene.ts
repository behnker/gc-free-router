import { AmbientLight, DirectionalLight, IcosahedronGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import type { SceneHandle } from "./types";

export function createScene(canvas: HTMLCanvasElement): SceneHandle {
  const renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(1);
  renderer.setSize(canvas.clientWidth || window.innerWidth, canvas.clientHeight || window.innerHeight, false);
  const scene = new Scene();
  const camera = new PerspectiveCamera(45, (canvas.clientWidth || 16) / (canvas.clientHeight || 9), 0.1, 100);
  camera.position.set(0, 0, 6);
  const mesh = new Mesh(new IcosahedronGeometry(1.6, 1), new MeshStandardMaterial({ color: 0xd7b35d, flatShading: true }));
  mesh.position.set(2.5, 0.5, 0);
  scene.add(mesh, new AmbientLight(0x404a5a, 1.5));
  const sun = new DirectionalLight(0xffffff, 2);
  sun.position.set(3, 4, 5);
  scene.add(sun);
  let frame = 0;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const draw = () => {
    if (!reduce) mesh.rotation.y += 0.004;
    renderer.render(scene, camera);
    frame = requestAnimationFrame(draw);
  };
  draw();
  return {
    dispose() {
      cancelAnimationFrame(frame);
      renderer.dispose();
    },
  };
}
