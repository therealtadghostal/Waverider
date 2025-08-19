import * as THREE from 'https://unpkg.com/three@0.179.1/build/three.module.js';
import { OrbitControls } from 'https://unpkg.com/three@0.179.1/examples/jsm/controls/OrbitControls.js';

const mount   = document.getElementById('stage');
const modeBtn = document.getElementById('mode');
const motionBtn = document.getElementById('motion');
const startBtn  = document.getElementById('start');
const calBtn    = document.getElementById('cal');
const speedEl   = document.getElementById('speed');
const stickWrap = document.getElementById('stickWrap');
const stick     = document.getElementById('stick');

let scene, camera, renderer, ctrl, ocean, board, clock;
const WORLD = 220;

let running=false, useTilt=true, hasMotion=false;
let tiltZero={ gamma:0, beta:0 }, tiltNow={ gamma:0, beta:0 };
let vel=new THREE.Vector2(0,0);

// Two Gerstner components
const waves = [
  { A:0.55, L:18.0, dir:new THREE.Vector2(1.0, 0.2).normalize(), speed:3.0 },
  { A:0.35, L:10.0, dir:new THREE.Vector2(0.2, 1.0).normalize(), speed:2.2 },
];

// Thumb joystick state
const stickState = { active:false, x:0, y:0 };

init();
ui();

function init(){
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0c0d);
  scene.fog = new THREE.FogExp2(0x081017, 0.008);

  camera = new THREE.PerspectiveCamera(60, innerWidth/innerHeight, 0.1, 800);
  camera.position.set(0, 8, 22);

  // Force WebGL for reliability
  renderer = new THREE.WebGLRenderer({ antialias:true, powerPreference:'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.1;
  mount.appendChild(renderer.domElement);

  const amb = new THREE.AmbientLight(0xffffff, 0.6);
  const dir = new THREE.DirectionalLight(0xffffff, 0.9);
  dir.position.set(20,40,10);
  scene.add(amb, dir);

  // Ocean: single draw, GPU vertex displacement
  const res = 300;
  const geo = new THREE.PlaneGeometry(WORLD, WORLD, res, res);
  geo.rotateX(-Math.PI/2);

  const uniforms = {
    uTime:{ value:0 },
    uA1:{ value:waves[0].A }, uL1:{ value:waves[0].L }, uS1:{ value:waves[0].speed }, uD1:{ value:waves[0].dir },
    uA2:{ value:waves[1].A }, uL2:{ value:waves[1].L }, uS2:{ value:waves[1].speed }, uD2:{ value:waves[1].dir },
    uDeepColor:{ value:new THREE.Color(0x09283b) },
    uShallowColor:{ value:new THREE.Color(0x1b6b8e) },
    uSkyColor:{ value:new THREE.Color(0x87a6c2) },
    uLightDir:{ value:new THREE.Vector3(0.35,0.9,0.3).normalize() },
    uF0:{ value:0.02 }
  };

  const oceanMat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */`
      uniform float uTime;
      uniform float uA1, uL1, uS1; uniform vec2 uD1;
      uniform float uA2, uL2, uS2; uniform vec2 uD2;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;

      vec3 gerstner(vec3 p, float A, float L, float S, vec2 D){
        float k = 6.2831853 / L;
        float phase = k*(D.x*p.x + D.y*p.z) - S*uTime;
        float s = sin(phase), c = cos(phase);
        p.x += D.x * A * c;
        p.z += D.y * A * c;
        p.y += A * s;
        return p;
      }
      void main(){
        vec3 p = position;
        p = gerstner(p, uA1, uL1, uS1, uD1);
        p = gerstner(p, uA2, uL2, uS2, uD2);
        vec4 wp = modelMatrix * vec4(p,1.0);
        vWorldPos = wp.xyz;
        vViewDir = normalize(cameraPosition - vWorldPos);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */`
      #ifdef GL_ES
      precision highp float;
      #endif
      uniform vec3 uDeepColor, uShallowColor, uSkyColor;
      uniform vec3 uLightDir;
      uniform float uF0; // Fresnel base reflectance
      varying vec3 vWorldPos;
      varying vec3 vViewDir;

      vec3 worldNormal(){
        vec3 dx = dFdx(vWorldPos);
        vec3 dy = dFdy(vWorldPos);
        return normalize(cross(dx, dy));
      }
      float fresnel(float cosTheta, float F0){
        return F0 + (1.0 - F0) * pow(1.0 - cosTheta, 5.0);
      }
      void main(){
        vec3 N = worldNormal();
        vec3 V = normalize(vViewDir);
        vec3 L = normalize(uLightDir);

        float NoV = max(dot(N,V),0.0);
        float NoL = max(dot(N,L),0.0);

        float depth = clamp((vWorldPos.y + 4.0) / 12.0, 0.0, 1.0);
        vec3 waterBase = mix(uDeepColor, uShallowColor, depth);
        vec3 diffuse = waterBase * (0.25 + 0.75*NoL);
        float horizon = pow(1.0 - NoV, 3.0);
        diffuse += uSkyColor * 0.12 * horizon;

        float Fr = fresnel(NoV, uF0);
        vec3 color = mix(diffuse, diffuse + vec3(0.6)*NoL, Fr); // cheap highlight
        gl_FragColor = vec4(color, 1.0);
      }
    `,
    defines:{ USE_DERIVATIVES:'' },
    // IMPORTANT for iOS WebGL1: turn on derivatives extension
    extensions:{ derivatives:true }
  });

  ocean = new THREE.Mesh(geo, oceanMat);
  scene.add(ocean);

  // Board
  const bgeo = new THREE.BoxGeometry(1.2, 0.15, 3.4);
  const bmat = new THREE.MeshStandardMaterial({ color:0xfff1d0, roughness:0.4, metalness:0.1 });
  board = new THREE.Mesh(bgeo, bmat);
  scene.add(board);

  // Controls
  ctrl = new OrbitControls(camera, renderer.domElement);
  ctrl.enablePan = false; ctrl.enableDamping = true; ctrl.dampingFactor = 0.06;
  ctrl.minDistance = 8; ctrl.maxDistance = 60;

  clock = new THREE.Clock();
  window.addEventListener('resize', ()=>{
    camera.aspect = innerWidth/innerHeight; camera.updateProjectionMatrix();
    renderer.setSize(innerWidth, innerHeight);
  });

  setupStick();
  renderer.setAnimationLoop(animate);
}

function waveHeight(x, z, t){
  let y=0;
  for(const w of waves){
    const k=(Math.PI*2)/w.L;
    const dot=k*(w.dir.x*x + w.dir.y*z) - w.speed*t;
    y += w.A * Math.sin(dot);
  }
  return y;
}
function waveNormal(x, z, t){
  const e=0.35;
  const hL=waveHeight(x-e,z,t), hR=waveHeight(x+e,z,t), hD=waveHeight(x,z-e,t), hU=waveHeight(x,z+e,t);
  return new THREE.Vector3(hL-hR, 2*e, hD-hU).normalize();
}

function animate(){
  const dt = Math.min(clock.getDelta(), 0.033);
  const t  = performance.now()/1000;

  ocean.material.uniforms.uTime.value = t;

  if(running){
    // Baseline forward drift so it always moves even without input/permission
    const baseForward = 2.0;

    const maxSpeed=13, accel=16, dragK=0.86;
    const input = getInput();
    const desired = new THREE.Vector2(input.x, input.y + baseForward/maxSpeed).multiplyScalar(maxSpeed);
    vel.add(desired.clone().sub(vel).multiplyScalar(accel*dt));
    vel.multiplyScalar(1 - (1-dragK)*dt*60);

    board.position.x += vel.x*dt;
    board.position.z += vel.y*dt;
    board.position.x = THREE.MathUtils.clamp(board.position.x, -WORLD*0.47, WORLD*0.47);
    board.position.z = THREE.MathUtils.clamp(board.position.z, -WORLD*0.47, WORLD*0.47);

    const y = waveHeight(board.position.x, board.position.z, t);
    const n = waveNormal (board.position.x, board.position.z, t);
    board.position.y = y + 0.22;

    const look = new THREE.Vector3(vel.x||0.0001, 0, vel.y||0.0001).normalize();
    const tangent = new THREE.Vector3().crossVectors(n, new THREE.Vector3(0,1,0)).normalize();
    const forward = look.lengthSq()<1e-3 ? tangent : look;
    const m = new THREE.Matrix4().lookAt(new THREE.Vector3(0,0,0), forward, n);
    board.quaternion.setFromRotationMatrix(m);

    const camOffset = new THREE.Vector3(0, 6 + 2*Math.abs(n.x)+2*Math.abs(n.z), 12);
    const target = board.position.clone().addScaledVector(forward, 2);
    const camPos = target.clone().add(camOffset.applyQuaternion(board.quaternion));
    camera.position.lerp(camPos, 0.1);
    camera.lookAt(target);

    speedEl.textContent = (vel.length()).toFixed(1) + ' m/s';
  }

  ctrl.update();
  renderer.render(scene, camera);
}

// ---------- UI / Input ----------
function ui(){
  modeBtn.onclick = ()=>{
    useTilt = !useTilt;
    modeBtn.textContent = 'Mode: ' + (useTilt ? 'Tilt' : 'Thumb');
    stickWrap.style.display = useTilt ? 'none' : 'block';
  };
  motionBtn.onclick = async ()=>{
    if(typeof DeviceMotionEvent !== 'undefined' &&
       typeof DeviceMotionEvent.requestPermission === 'function'){
      try{
        const p = await DeviceMotionEvent.requestPermission();
        hasMotion = (p === 'granted');
      }catch{}
    }
  };
  startBtn.onclick = ()=>{
    running = true;
    ctrl.enableDamping = false;
    // Auto-fallback: if no motion events, switch to Thumb mode so it "does something"
    setTimeout(()=>{
      if(!hasMotion && useTilt){
        useTilt = false;
        modeBtn.textContent = 'Mode: Thumb';
        stickWrap.style.display = 'block';
      }
    }, 800);
  };
  calBtn.onclick = ()=>{ tiltZero = {...tiltNow}; };

  // Mark that motion events are arriving
  window.addEventListener('deviceorientation', (e)=>{
    hasMotion = true;
    tiltNow.gamma = (e.gamma||0);
    tiltNow.beta  = (e.beta||0);
  });
}

function getInput(){
  if(useTilt){
    const dz=2.0;
    const gx=(tiltNow.gamma - tiltZero.gamma);
    const by=(tiltNow.beta  - tiltZero.beta);
    let x=THREE.MathUtils.clamp(gx/25,-1,1);
    let y=THREE.MathUtils.clamp(by/25,-1,1);
    if(Math.abs(x)<dz/25) x=0;
    if(Math.abs(y)<dz/25) y=0;
    return { x, y:-y };
  }else{
    return { x:stickState.x, y:stickState.y };
  }
}

// Thumb joystick
function setupStick(){
  function setFromEvent(ev){
    const r = stickWrap.getBoundingClientRect();
    const cx = r.left + r.width/2;
    const cy = r.top  + r.height/2;
    const x = (ev.clientX - cx) / (r.width/2);
    const y = (ev.clientY - cy) / (r.height/2);
    stickState.x = THREE.MathUtils.clamp(x, -1, 1);
    stickState.y = THREE.MathUtils.clamp(y, -1, 1);
    stick.style.transform = `translate(${stickState.x*40}px, ${stickState.y*40}px)`;
  }
  function reset(){ stickState.x = stickState.y = 0; stick.style.transform = 'translate(-50%,-50%)'; }
  stickWrap.addEventListener('pointerdown', (e)=>{ stickState.active=true; stick.setPointerCapture(e.pointerId); setFromEvent(e); });
  stickWrap.addEventListener('pointermove', (e)=>{ if(stickState.active) setFromEvent(e); });
  stickWrap.addEventListener('pointerup',   ()=>{ stickState.active=false; reset(); });
}