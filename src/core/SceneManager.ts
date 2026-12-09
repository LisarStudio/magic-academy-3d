import * as THREE from 'three';
import { isIntegratedGraphicsAdapter, isMobileDevice, renderPixelRatio } from './DevicePerformance';

export class SceneManager {
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public renderer: THREE.WebGLRenderer;
  public readonly integratedGraphics: boolean;
  public dirLight!: THREE.DirectionalLight;
  public ambientLight!: THREE.AmbientLight;
  private firstSceneRenderLogged = false;

  constructor(canvas: HTMLCanvasElement) {
    // 1. Scene
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0a0918); // Dark atmospheric night blue
    this.scene.fog = new THREE.FogExp2(0x0a0918, 0.025);

    // 2. Camera
    this.camera = new THREE.PerspectiveCamera(
      60,
      window.innerWidth / window.innerHeight,
      0.1,
      200
    );
    this.camera.position.set(0, 3, 5);

    // 3. Renderer
    const isMobile = isMobileDevice();

    const probeAttributes: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    };
    const probeCanvas = document.createElement('canvas');
    const probeContext = (probeCanvas.getContext('webgl2', probeAttributes) ?? probeCanvas.getContext('webgl', probeAttributes)) as
      WebGLRenderingContext | WebGL2RenderingContext | null;
    this.integratedGraphics = probeContext ? isIntegratedGraphicsAdapter(probeContext) : false;
    probeContext?.getExtension('WEBGL_lose_context')?.loseContext();
    const contextAttributes: WebGLContextAttributes = {
      alpha: false,
      antialias: !isMobile && !this.integratedGraphics,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    };
    const context = (canvas.getContext('webgl2', contextAttributes) ?? canvas.getContext('webgl', contextAttributes)) as
      WebGLRenderingContext | WebGL2RenderingContext | null;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context: context ?? undefined,
      antialias: !isMobile && !this.integratedGraphics, // Avoid MSAA overhead on integrated GPUs
      powerPreference: 'high-performance',
      precision: isMobile ? 'mediump' : 'highp'
    });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(renderPixelRatio(this.integratedGraphics ? 0.82 : 1));
    // Keep GLTF albedo textures and CSS-authored colors consistent across WebGL platforms.
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Dynamic shadow maps are expensive on phones; keep ambient and rim lighting.
    this.renderer.shadowMap.enabled = !isMobile && !this.integratedGraphics;
    this.renderer.shadowMap.type = isMobile || this.integratedGraphics ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.3; // Bright, readable scene

    // 4. Lighting
    this.setupLighting();

    // 5. Window Resize Listener
    window.addEventListener('resize', () => this.onWindowResize());
  }

  private setupLighting(): void {
    const isMobile = isMobileDevice();

    // Ambient moon / morning glow
    this.ambientLight = new THREE.AmbientLight(0x404870, 1.0);
    this.scene.add(this.ambientLight);

    // Main celestial light direction
    this.dirLight = new THREE.DirectionalLight(0x7588c4, 1.8);
    this.dirLight.position.set(20, 40, -10);
    this.dirLight.castShadow = !isMobile && !this.integratedGraphics;
    this.dirLight.shadow.mapSize.width = isMobile ? 512 : 1024;
    this.dirLight.shadow.mapSize.height = isMobile ? 512 : 1024;
    this.dirLight.shadow.camera.near = 0.5;
    this.dirLight.shadow.camera.far = isMobile ? 90 : 150;
    this.dirLight.shadow.radius = isMobile ? 1 : 2.5;

    const shadowSize = isMobile ? 36 : 50; // Optimized shadow frustum for mobile 60 FPS
    this.dirLight.shadow.camera.left = -shadowSize;
    this.dirLight.shadow.camera.right = shadowSize;
    this.dirLight.shadow.camera.top = shadowSize;
    this.dirLight.shadow.camera.bottom = -shadowSize;
    this.dirLight.shadow.bias = -0.0003;

    this.scene.add(this.dirLight);
  }

  private onWindowResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  public render(): void {
    const measureFirstSceneRender = !this.firstSceneRenderLogged;
    const startedAt = measureFirstSceneRender ? performance.now() : 0;
    this.renderer.render(this.scene, this.camera);
    if (measureFirstSceneRender) {
      this.firstSceneRenderLogged = true;
      const info = this.renderer.info;
      console.info('[RenderPerf] First gameplay scene render completed', {
        durationMs: +(performance.now() - startedAt).toFixed(1),
        drawCalls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
        programs: info.programs?.length ?? 0,
      });
    }
  }

  /** Turn the expensive directional shadow pass off under sustained frame pressure. */
  public setDynamicShadowsEnabled(enabled: boolean): void {
    const active = enabled && !isMobileDevice() && !this.integratedGraphics;
    this.renderer.shadowMap.enabled = active;
    if (this.dirLight) this.dirLight.castShadow = active;
  }
}
