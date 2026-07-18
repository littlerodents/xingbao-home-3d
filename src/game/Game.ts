import * as THREE from 'three';
import { InputController } from '../core/InputController';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { Player, type ArenaBounds } from '../entities/Player';
import { AudioSystem } from '../systems/AudioSystem';
import { CameraRig } from '../systems/CameraRig';
import { Hud } from '../systems/Hud';

// The level is a deliberately narrow, authored path.  These are gameplay rails,
// not only decoration, so no stage can be bypassed from the grass at either side.
const ARENA: ArenaBounds = { halfWidth: 2.4, halfDepth: 18 };
type Level = 1 | 2 | 3 | 4;
type Interactable = { id: string; label: string; position: THREE.Vector3; group: THREE.Group; active: boolean; action: () => void };
type Hazard = { z: number; width: number; active: boolean; group: THREE.Group };

/** A small, non-diagnostic platform-puzzle journey. */
export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 80);
  private readonly player = new Player();
  private readonly audio = new AudioSystem();
  private readonly hud = new Hud();
  private readonly cameraRig = new CameraRig(this.camera, new THREE.Vector3(0, 8.8, 9));
  private readonly input: InputController;
  private readonly loop = new Loop((delta, elapsed) => this.update(delta, elapsed), () => this.render());
  private readonly tuning = { speed: 5.1, dashMultiplier: 1.28, acceleration: 16, cameraLag: 0.13, maxDpr: 2 };
  private readonly interactables: Interactable[] = [];
  private readonly hazards: Hazard[] = [];
  private readonly objectiveMarker = new THREE.Group();
  private readonly temp = new THREE.Vector3();
  private frame = 0;
  private elapsed = 0;
  private level: Level = 1;
  private nearby: Interactable | null = null;
  private quietSwitchOn = false;
  private mapPieces = 0;
  private expressionChosen = false;
  private paused = false;
  private reducedMotion = false;
  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.code === 'KeyE') { event.preventDefault(); this.interact(); }
  };

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = createRenderer(canvas);
    this.renderer.toneMappingExposure = 1.13;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.input = new InputController(this.el('#touch-stick'), this.el('#touch-knob'), this.el('#dash-button'), this.el('#jump-button'));
    this.createWorld();
    this.player.group.position.set(0, 0.06, 7.2);
    this.cameraRig.snapTo(this.player.group.position);
    this.bindUi();
    this.updateUi();
    resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr);
    window.addEventListener('keydown', this.onKeyDown);
    this.installTestHooks();
  }

  start(): void { this.loop.start(); }
  dispose(): void { this.loop.stop(); this.input.dispose(); this.audio.dispose(); this.player.dispose(); this.renderer.dispose(); window.removeEventListener('keydown', this.onKeyDown); }

  private update(delta: number, elapsed: number): void {
    this.frame += 1;
    this.elapsed += delta;
    resizeRenderer(this.renderer, this.camera, this.tuning.maxDpr);
    if (!this.paused) {
      this.player.updatePlatformer(delta, this.reducedMotion ? 0 : elapsed, this.input, this.tuning, ARENA);
      this.enforceProgressGates();
    }
    if (!this.reducedMotion) this.animateWorld(elapsed);
    if (!this.paused) {
      this.nearby = this.findNearby();
      this.checkHazards();
      this.updateUi();
    }
    this.cameraRig.update(delta, this.player.group.position, this.tuning.cameraLag);
    this.publishDiagnostics();
  }

  private render(): void { this.renderer.render(this.scene, this.camera); }

  private createWorld(): void {
    this.scene.background = new THREE.Color('#b9dfee');
    this.scene.fog = new THREE.Fog('#b9dfee', 21, 42);
    this.scene.add(new THREE.HemisphereLight('#fff7dd', '#47725c', 2.2));
    const sun = new THREE.DirectionalLight('#fff0be', 2.6); sun.position.set(-7, 12, 8); sun.castShadow = true; sun.shadow.mapSize.set(1536, 1536); this.scene.add(sun);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(16, 40), new THREE.MeshStandardMaterial({ color: '#6aa46f', roughness: .9 }));
    ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; ground.position.z = -5; this.scene.add(ground);
    this.addPath(); this.addNoiseLevel(); this.addRouteLevel(); this.addExpressionLevel(); this.addGreenHouse(); this.createObjectiveMarker(); this.scene.add(this.player.group);
  }

  private addPath(): void {
    for (let z = 8; z >= -15; z -= 2.2) {
      const stone = new THREE.Mesh(new THREE.BoxGeometry(4.8, .22, 1.42), new THREE.MeshStandardMaterial({ color: z % 4 ? '#f7e8b6' : '#f4d893', roughness: .78 }));
      stone.position.set(0, .11, z); stone.receiveShadow = true; stone.castShadow = true; this.scene.add(stone);
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(.18, .52, 3), new THREE.MeshStandardMaterial({ color: '#3d9bc0', emissive: '#1d6077', emissiveIntensity: .18 }));
      arrow.position.set(0, .37, z - .18); arrow.rotation.x = Math.PI / 2; arrow.castShadow = true; this.scene.add(arrow);
    }
    // Repeated fence posts make the collider-sized rail visible before a player
    // reaches it; the player clamp above is the authoritative collision proxy.
    for (const x of [-2.32, 2.32]) {
      for (let z = 7.8; z >= -16; z -= 1.25) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(.1, .13, .72, 8), new THREE.MeshStandardMaterial({ color: '#886143', roughness: .8 }));
        post.position.set(x, .36, z); post.castShadow = true; this.scene.add(post);
      }
      const rail = new THREE.Mesh(new THREE.BoxGeometry(.1, .11, 24.2), new THREE.MeshStandardMaterial({ color: '#d9b477', roughness: .7 }));
      rail.position.set(x, .65, -4); rail.castShadow = true; this.scene.add(rail);
    }
    for (const x of [-6.5, 6.5]) for (let z = 7; z >= -16; z -= 3) this.scene.add(this.tree(x, z));
  }

  private addNoiseLevel(): void {
    for (const z of [4.3, 2.35]) {
      const group = new THREE.Group();
      for (let x = -2; x <= 2; x += 1) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(.35, .07, 8, 20), new THREE.MeshStandardMaterial({ color: '#ed6c75', emissive: '#b32e53', emissiveIntensity: .45 }));
        ring.position.set(x, .58, 0); ring.rotation.x = Math.PI / 2; group.add(ring);
      }
      group.position.z = z; this.scene.add(group); this.hazards.push({ z, width: 2.7, active: true, group });
    }
    this.addInteractable('quiet-switch', '按 E 打开“安静模式”', 0, 5.62, () => {
      if (this.quietSwitchOn) return;
      this.quietSwitchOn = true;
      for (const hazard of this.hazards) { hazard.active = false; hazard.group.visible = false; }
      this.hud.setStatus('环境安静了一些。不是每个人都需要同样的安静，但可调节的环境会给人更多选择。');
    }, this.switchModel(true));
    this.addInteractable('gate-one', '按 E 进入下一段', 0, -0.25, () => {
      if (!this.quietSwitchOn) { this.hud.setStatus('先找到“调低声音”的按钮。'); return; }
      this.advance(2, '有些自闭症者对声音、光线或触感更敏感；重点不是“忍住”，而是让环境能被调整，并尊重每个人不同的需要。');
    }, this.arch('#be759a'));
  }

  private addRouteLevel(): void {
    this.sign('第二关 · 路线突然变了', -2.6, '#4b7c9d');
    const spots: Array<[number, number]> = [[-1.15, -3.6], [1.15, -5.1], [0, -6.4]];
    spots.forEach(([x, z], index) => this.addInteractable(`map-${index}`, '按 E 找到路线线索', x, z, () => {
      const item = this.interactables.find((entry) => entry.id === `map-${index}`); if (!item?.active) return;
      item.active = false; item.group.visible = false; this.mapPieces += 1; this.hud.setStatus(`找到 ${this.mapPieces}/3 张路线线索。`);
    }, this.mapPiece()));
    this.addInteractable('gate-two', '按 E 看清下一步', 0, -8.2, () => {
      if (this.mapPieces < 3) { this.hud.setStatus('还有路线线索没有找到。'); return; }
      this.advance(3, '对有些人来说，临时变化和不清楚的下一步会很耗费心力。清晰的视觉提示、提前告知和备选方案，能让路更可预测。');
    }, this.arch('#6096c0'));
  }

  private addExpressionLevel(): void {
    this.sign('第三关 · 把需要放上表达板', -10, '#da8a5f');
    const board = this.expressionBoard(); board.position.set(0, .2, -11.8); this.scene.add(board);
    this.addInteractable('expression', '按 E 选择一句表达', 0, -11.1, () => this.openExpressionChoice(), board);
    this.addInteractable('gate-three', '按 E 前往绿色房子', 0, -13.45, () => {
      if (!this.expressionChosen) { this.hud.setStatus('先在表达板上选择一句想传达的话。'); return; }
      this.level = 4; this.hud.setStatus('绿色房子在前面。走近门口，按 E 回家。'); this.updateUi();
    }, this.arch('#da9b55'));
  }

  private addGreenHouse(): void {
    const house = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(5.8, 4.2, 2.5), new THREE.MeshStandardMaterial({ color: '#4fa36f', roughness: .72 })); wall.position.y = 2.1;
    const roof = new THREE.Mesh(new THREE.ConeGeometry(4.25, 2.35, 4), new THREE.MeshStandardMaterial({ color: '#2f694d', roughness: .65 })); roof.position.y = 5.25; roof.rotation.y = Math.PI / 4;
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.35, 2.25, .15), new THREE.MeshStandardMaterial({ color: '#f7df9e', roughness: .65 })); door.position.set(0, 1.18, 1.31);
    house.add(wall, roof, door); house.position.set(0, 0, -16.7); house.traverse((node) => { if (node instanceof THREE.Mesh) { node.castShadow = true; node.receiveShadow = true; }}); this.scene.add(house);
    this.addInteractable('home', '按 E 走进绿色房子', 0, -15.6, () => { if (this.level === 4) { this.paused = true; this.hud.showEnd(); } }, house);
  }

  private sign(text: string, z: number, color: string): void {
    const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 150; const ctx = canvas.getContext('2d'); if (!ctx) return;
    ctx.fillStyle = color; ctx.fillRect(0, 0, 512, 150); ctx.fillStyle = '#fff8e5'; ctx.font = '700 38px sans-serif'; ctx.textAlign = 'center'; ctx.fillText(text, 256, 90);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(4.8, 1.4), new THREE.MeshBasicMaterial({ map: texture })); board.position.set(0, 3, z); this.scene.add(board);
  }

  private addInteractable(id: string, label: string, x: number, z: number, action: () => void, group: THREE.Group): void {
    group.position.set(x, group.position.y || .12, z); this.scene.add(group); this.interactables.push({ id, label, position: new THREE.Vector3(x, 0, z), group, active: true, action });
  }

  private switchModel(withLabel = false): THREE.Group { const g = new THREE.Group(); const base = new THREE.Mesh(new THREE.CylinderGeometry(.7,.82,.42,18), new THREE.MeshStandardMaterial({color:'#d9f0e6',roughness:.55})); base.position.y=.28; const button = new THREE.Mesh(new THREE.CylinderGeometry(.46,.46,.25,18), new THREE.MeshStandardMaterial({color:'#4fae8b',emissive:'#1c8b66',emissiveIntensity:.45})); button.position.y=.62; const ring = new THREE.Mesh(new THREE.TorusGeometry(.72,.07,8,24), new THREE.MeshBasicMaterial({color:'#f8c958'})); ring.rotation.x=Math.PI/2; ring.position.y=.12; g.add(base,button,ring); if(withLabel) g.add(this.labelPlane('安静模式', '#2f765a', 1.95, .48, 1.65)); return g; }
  private mapPiece(): THREE.Group { const g = new THREE.Group(); const card = new THREE.Mesh(new THREE.BoxGeometry(.8,.08,.95), new THREE.MeshStandardMaterial({color:'#e7f2ff',roughness:.6})); card.position.y=.42; const arrow = new THREE.Mesh(new THREE.ConeGeometry(.21,.52,3), new THREE.MeshStandardMaterial({color:'#4c8fc0'})); arrow.position.set(0,.54,0); arrow.rotation.z=-Math.PI/2; g.add(card,arrow); return g; }
  private arch(color: string): THREE.Group { const g=new THREE.Group(); const m=new THREE.MeshStandardMaterial({color,roughness:.5,emissive:color,emissiveIntensity:.12}); [-1,1].forEach(x=>{const p=new THREE.Mesh(new THREE.CylinderGeometry(.19,.23,2.2,12),m);p.position.set(x,1.1,0);g.add(p)}); const top=new THREE.Mesh(new THREE.TorusGeometry(1,.19,10,24,Math.PI),m);top.position.y=2.18;top.rotation.z=Math.PI;g.add(top);return g; }
  private expressionBoard(): THREE.Group { const g=new THREE.Group(); const panel=new THREE.Mesh(new THREE.BoxGeometry(3.9,2.2,.25),new THREE.MeshStandardMaterial({color:'#fff7df',roughness:.7})); panel.position.y=1.55; const stem=new THREE.Mesh(new THREE.CylinderGeometry(.1,.1,1.1,10),new THREE.MeshStandardMaterial({color:'#825b3a'}));stem.position.y=.55; g.add(panel,stem); return g; }
  private tree(x:number,z:number): THREE.Group { const g=new THREE.Group(); const trunk=new THREE.Mesh(new THREE.CylinderGeometry(.18,.25,1.5,8),new THREE.MeshStandardMaterial({color:'#7c573c'})); trunk.position.y=.75; const crown=new THREE.Mesh(new THREE.SphereGeometry(.85,12,10),new THREE.MeshStandardMaterial({color:'#397455',roughness:.85}));crown.position.y=1.75;g.add(trunk,crown);g.position.set(x,0,z);g.traverse(n=>{if(n instanceof THREE.Mesh)n.castShadow=true});return g; }

  private labelPlane(text: string, color: string, width: number, height: number, y: number): THREE.Mesh {
    const canvas = document.createElement('canvas'); canvas.width = 512; canvas.height = 128; const context = canvas.getContext('2d'); if (!context) throw new Error('Missing canvas context');
    context.fillStyle = color; context.fillRect(0, 0, 512, 128); context.fillStyle = '#fff9e7'; context.font = '700 52px sans-serif'; context.textAlign = 'center'; context.fillText(text, 256, 79);
    const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshBasicMaterial({ map: texture, transparent: true })); label.position.set(0, y, .06); return label;
  }
  private createObjectiveMarker(): void { const arrow = new THREE.Mesh(new THREE.ConeGeometry(.28,.7,4),new THREE.MeshStandardMaterial({color:'#ffd25e',emissive:'#dc8f22',emissiveIntensity:.5})); arrow.name='arrow'; arrow.rotation.x=Math.PI; const ring=new THREE.Mesh(new THREE.TorusGeometry(.48,.06,8,24),new THREE.MeshBasicMaterial({color:'#fff3b1'})); ring.rotation.x=Math.PI/2; ring.name='ring'; this.objectiveMarker.add(arrow,ring); this.scene.add(this.objectiveMarker); }
  private animateWorld(elapsed: number): void { for (const hazard of this.hazards) hazard.group.children.forEach((node,index)=>{ node.position.y=.58+Math.sin(elapsed*5+index)*.12; }); const arrow=this.objectiveMarker.getObjectByName('arrow'); const ring=this.objectiveMarker.getObjectByName('ring'); if(arrow) arrow.position.y=2.55+Math.sin(elapsed*3)*.16; if(ring) ring.rotation.z+=.04; }
  private enforceProgressGates(): void {
    const holdAt = (z: number) => {
      if (this.player.group.position.z < z) {
        this.player.group.position.z = z;
        this.player.velocity.z = 0;
      }
    };
    if (this.level === 1 && !this.quietSwitchOn) holdAt(.42);
    if (this.level === 2 && this.mapPieces < 3) holdAt(-7.58);
    if (this.level === 3 && !this.expressionChosen) holdAt(-12.82);
  }
  private findNearby(): Interactable | null { let nearest:Interactable|null=null; let distance=1.25; for(const item of this.interactables){if(!item.active)continue; this.temp.copy(this.player.group.position).sub(item.position);this.temp.y=0;const d=this.temp.length();if(d<distance){nearest=item;distance=d;}}return nearest; }
  private checkHazards(): void { if(this.player.isAirborne()||this.quietSwitchOn)return; for(const hazard of this.hazards){if(!hazard.active)continue; if(Math.abs(this.player.group.position.z-hazard.z)<.35&&Math.abs(this.player.group.position.x)<hazard.width){this.player.group.position.set(0,.06,7.2);this.player.velocity.set(0,0,0);this.hud.setStatus('被突如其来的声音挡住了。可以跳过去，或先找“调低声音”的按钮。');break;}} }
  private interact(): void { if(this.paused)return; this.nearby?.action(); }
  private advance(level:Level,reflection:string):void { this.level=level; this.paused=true; this.hud.showReflection(reflection); this.updateUi(); }
  private openExpressionChoice():void { this.paused=true; this.el('#choice-modal').removeAttribute('hidden'); }
  private chooseExpression(text:string):void { this.expressionChosen=true; this.paused=false; this.el('#choice-modal').setAttribute('hidden',''); this.hud.setStatus(`你选择了「${text}」。表达方式可以很多，重要的是对方愿意看见、回应并协商。`); }
  private bindUi():void { this.el<HTMLButtonElement>('#interact-button').addEventListener('click',()=>this.interact()); this.el<HTMLButtonElement>('#touch-interact').addEventListener('click',()=>this.interact()); this.el<HTMLButtonElement>('#reflection-next').addEventListener('click',()=>{this.paused=false;this.hud.closeReflection();}); this.el<HTMLButtonElement>('#restart-button').addEventListener('click',()=>this.restart()); this.el<HTMLButtonElement>('#end-restart').addEventListener('click',()=>{this.hud.closeEnd();this.restart();}); document.querySelectorAll<HTMLButtonElement>('[data-expression]').forEach(button=>button.addEventListener('click',()=>this.chooseExpression(button.dataset.expression??''))); }
  private restart():void { this.level=1;this.quietSwitchOn=false;this.mapPieces=0;this.expressionChosen=false;this.paused=false;this.player.group.position.set(0,.06,7.2);this.player.velocity.set(0,0,0);for(const item of this.interactables){item.active=true;item.group.visible=true;}for(const hazard of this.hazards){hazard.active=true;hazard.group.visible=true;}this.hud.closeReflection();this.hud.closeEnd();this.el('#choice-modal').setAttribute('hidden','');this.cameraRig.snapTo(this.player.group.position);this.updateUi();}
  private updateUi():void { const progress=this.level===1?(this.quietSwitchOn?'声音已调低，前往紫色门':'前方绿色“安静模式”按钮'):this.level===2?`${this.mapPieces}/3 条路线线索`:this.level===3?(this.expressionChosen?'表达已放上表达板':'前往表达板，选择一句话'):'前往绿色房子的门'; this.hud.setLevel(`第 ${Math.min(this.level,3)} 关`,progress); this.hud.setNearby(this.nearby?`${this.nearby.label} · 按 E 或点击「互动」`:'跟随蓝色箭头与头顶的金色信标。'); this.updateObjectiveMarker(); }
  private updateObjectiveMarker(): void { const byId=(id:string)=>this.interactables.find((item)=>item.id===id&&item.active); const target=this.level===1?(this.quietSwitchOn?byId('gate-one'):byId('quiet-switch')):this.level===2?(byId('map-0')??byId('map-1')??byId('map-2')??byId('gate-two')):this.level===3?(this.expressionChosen?byId('gate-three'):byId('expression')):byId('home'); if(!target){this.objectiveMarker.visible=false;return;} this.objectiveMarker.visible=true; this.objectiveMarker.position.set(target.position.x,0,target.position.z); }
  private installTestHooks():void { window.__THREE_GAME_TEST_HOOKS__={seed:()=>undefined,setState:(name)=>{if(name==='active-play')this.restart();if(name==='complete'){this.level=4;this.player.group.position.set(0,.06,-15.6);this.nearby=this.interactables.find((item)=>item.id==='home')??null;this.updateUi();}},setPausedForScreenshot:(value)=>{this.paused=value;},setReducedMotion:(value)=>{this.reducedMotion=value;},hideDebugUi:()=>undefined}; }
  private publishDiagnostics():void { const info=this.renderer.info;window.__THREE_GAME_DIAGNOSTICS__={frame:this.frame,elapsed:this.elapsed,score:(this.quietSwitchOn?1:0)+this.mapPieces+(this.expressionChosen?1:0),targetScore:5,complete:this.level===4,player:{position:{x:this.player.group.position.x,y:this.player.group.position.y,z:this.player.group.position.z},speed:this.player.velocity.length()},renderer:{calls:info.render.calls,triangles:info.render.triangles,geometries:info.memory.geometries,textures:info.memory.textures},canvas:{clientWidth:this.canvas.clientWidth,clientHeight:this.canvas.clientHeight,width:this.canvas.width,height:this.canvas.height,dpr:Math.min(window.devicePixelRatio||1,this.tuning.maxDpr)}}; }
  private el<T extends HTMLElement=HTMLElement>(selector:string):T { const node=document.querySelector<T>(selector);if(!node)throw new Error(`Missing element: ${selector}`);return node; }
}
