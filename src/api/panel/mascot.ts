// The BeatDock mascot in 3D: one fragment shader on a small canvas. It lies over the logo, which stays when there is
// no WebGL. It draws only while it can be seen.
import { calm } from "./effects.js";
import { canvasSide, createMotion, type Mood, type Pose, stillPose } from "./pose.js";

const VERTEX = "attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}";
const FRAGMENT = `precision highp float;
uniform vec2 size,look;uniform float blink,bob,smile,tilt,talk;
mat2 rot(float a){float c=cos(a),s=sin(a);return mat2(c,-s,s,c);}
float smin(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
float box(vec3 p,vec3 b,float r){vec3 q=abs(p)-b+r;return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;}
float caps(vec3 p,vec3 a,vec3 b,float r){vec3 d=b-a,q=p-a;return length(q-d*clamp(dot(q,d)/dot(d,d),0.,1.))-r;}
vec3 turn(vec3 p){p.y-=bob;p.xy*=rot(tilt);p.yz*=rot(-look.y);p.xz*=rot(look.x);return p;}
float bodyD(vec3 p){return box(p,vec3(1.03,.93,.68)+vec3(.07,.06,.09)*(1.-min(dot(p,p)*.42,1.)),.42)*.92;}
float phones(vec3 p){
  vec3 q=vec3(abs(p.x),p.yz);
  float cushion=box(q-vec3(1.13,-.04,0.),vec3(.16,.62,.52),.15);
  float cup=box(q-vec3(1.37,-.04,0.),vec3(.2,.52,.44),.19);
  vec2 e=vec2(length(p.xy*vec2(1.,1.)-vec2(0.,.36))-1.17,p.z);
  float band=p.y>.36?length(max(abs(e)-vec2(.05,.13),0.))-.075:length(max(abs(vec2(q.x-1.17,p.z))-vec2(.05,.13),0.))-.075+max(-p.y,0.);
  return smin(min(cushion,cup),band,.08);
}
float mic(vec3 p){
  float d=caps(p,vec3(1.2,-.5,.2),vec3(1.12,-.78,.5),.055);
  d=smin(d,caps(p,vec3(1.12,-.78,.5),vec3(.78,-.95,.78),.055),.08);
  return smin(d,box(p-vec3(.64,-.96,.84),vec3(.19,.13,.13),.12),.03);
}
float eyes(vec3 p){
  vec3 q=vec3(abs(p.x)-.45,p.y-.1,p.z-.76);
  float h=.12*(1.-blink);
  vec3 o=q;o.y-=clamp(o.y,-h,h);
  float open=length(o*vec3(1.,1.,1.8))*.56-.056*(1.-.55*blink);
  if(blink<.6)return open;
  vec3 k=q-vec3(0.,-.07,0.);
  float w=clamp(atan(k.x,k.y),-.95,.95);
  return (length((k-vec3(sin(w)*.13,cos(w)*.13,0.))*vec3(1.,1.,1.6))-.038)*.6;
}
float mouth(vec3 p){
  vec3 q=p-vec3(0.,-.02+.04*smile,.765);
  float r=.36-.03*smile,a=clamp(atan(q.x,-q.y),-.92-.12*smile,.92+.12*smile);
  float line=(length((q-vec3(sin(a)*r,-cos(a)*r,0.))*vec3(1.,1.,1.6))-.04)*.6;
  if(talk<.02)return line;
  vec3 e=(p-vec3(0.,-.36,.76))/vec3(.2-.05*talk,.03+.13*talk,.05);
  float open=(length(e)-1.)*.05;
  return mix(line,open,smoothstep(.0,.25,talk));
}
vec2 near(vec2 a,vec2 b){return a.x<b.x?a:b;}
vec2 scene(vec3 p){p=turn(p);
  vec2 d=vec2(bodyD(p),1.);d=near(d,vec2(phones(p),2.));d=near(d,vec2(mic(p),2.));
  return near(d,vec2(min(eyes(p),mouth(p)),3.));}
vec3 normalAt(vec3 p){vec2 e=vec2(.0015,-.0015);
  return normalize(e.xyy*scene(p+e.xyy).x+e.yyx*scene(p+e.yyx).x+e.yxy*scene(p+e.yxy).x+e.xxx*scene(p+e.xxx).x);}
float shade(vec3 p,vec3 l){float r=1.,t=.05;for(int i=0;i<14;i++){float d=scene(p+l*t).x;r=min(r,7.*d/t);t+=clamp(d,.03,.22);if(r<.01)break;}return clamp(r,0.,1.);}
float occ(vec3 p,vec3 n){float o=0.,s=1.;for(int i=1;i<5;i++){float h=.07*float(i);o+=(h-scene(p+n*h).x)*s;s*=.7;}return clamp(1.-1.7*o,0.,1.);}
vec4 pixel(vec2 uv){
  vec3 ro=vec3(0.,.17,8.1),rd=normalize(vec3(uv,-4.35));
  float t=6.;vec2 h=vec2(1.);
  for(int i=0;i<64;i++){h=scene(ro+rd*t);if(h.x<.0012||t>10.)break;t+=h.x*.9;}
  if(h.x>.01)return vec4(0.);
  vec3 p=ro+rd*t,n=normalAt(p),q=turn(p);
  vec3 base=mix(vec3(.105,.085,.56),vec3(.46,.2,.76),smoothstep(-.9,.8,q.y));
  float gloss=26.,spec=.16;
  if(h.y>1.5){base=vec3(.03,.25,.34);spec=.2;}
  if(h.y>2.5){base=vec3(.028,.018,.065);gloss=50.;spec=.4;}
  vec3 key=normalize(vec3(-.5,.75,.85)),fill=normalize(vec3(.9,-.1,.5));
  float dif=max(dot(n,key),0.)*mix(.35,1.,shade(p+n*.01,key)),ao=occ(p,n);
  float wrap=.5+.5*dot(n,key),rim=pow(1.-max(dot(n,-rd),0.),3.);
  vec3 c=base*(dif*.95+wrap*.5+max(dot(n,fill),0.)*.14)*mix(.45,1.,ao);
  c+=spec*pow(max(dot(n,normalize(key-rd)),0.),gloss)*ao;
  c+=rim*mix(base,vec3(.45,.4,1.),.5)*.45*ao;
  return vec4(pow(c,vec3(1./2.2)),1.);
}
void main(){vec4 c=vec4(0.);
  for(int i=0;i<4;i++){vec2 o=vec2(mod(float(i),2.),floor(float(i)*.5))*.5-.25;c+=pixel((gl_FragCoord.xy+o-.5*size)*2./size.y*.95);}
  c/=4.;gl_FragColor=c;}`;

const FRAME_MS = 1000 / 30;
// A frame of the screen can come a little early.
const EARLY_MS = 4;
const SCALARS = ["blink", "bob", "smile", "tilt", "talk"] as const;

export interface Mascot {
  setMood(mood: Mood): void;
  talk(ms: number): void;
  unmount(): void;
}

function attach(gl: WebGLRenderingContext, program: WebGLProgram, type: number, source: string): void {
  const shader = gl.createShader(type);
  if (!shader) return;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  gl.attachShader(program, shader);
}

function createDraw(canvas: HTMLCanvasElement): ((pose: Pose) => void) | null {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return null;
  const program = gl.createProgram();
  attach(gl, program, gl.VERTEX_SHADER, VERTEX);
  attach(gl, program, gl.FRAGMENT_SHADER, FRAGMENT);
  gl.bindAttribLocation(program, 0, "p");
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const [size, look] = [gl.getUniformLocation(program, "size"), gl.getUniformLocation(program, "look")];
  const scalars = SCALARS.map((name) => [name, gl.getUniformLocation(program, name)] as const);
  return (pose) => {
    const side = canvasSide(canvas.clientWidth, window.devicePixelRatio);
    // Setting the size clears the canvas, even to the same one.
    if (canvas.width !== side) canvas.width = canvas.height = side;
    gl.viewport(0, 0, side, side);
    gl.uniform2f(size, side, side);
    gl.uniform2f(look, pose.x, pose.y);
    for (const [name, place] of scalars) gl.uniform1f(place, pose[name]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

// Where the pointer is, from the middle of the mascot. Far away counts less and less.
function direction(holder: HTMLElement, event: PointerEvent): [number, number] {
  const box = holder.getBoundingClientRect();
  const [x, y] = [event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2];
  const far = Math.hypot(x, y) + box.width || 1;
  return [(x / far) * 0.95, (y / far) * 0.7];
}

function followPointer(look: (event: PointerEvent) => void, signal: AbortSignal): void {
  for (const type of ["pointermove", "pointerdown"] as const) window.addEventListener(type, look, { passive: true, signal });
}

export function mountMascot(holder: HTMLElement): Mascot {
  const canvas = document.createElement("canvas");
  const motion = createMotion();
  const gone = new AbortController();
  const still = window.matchMedia("(prefers-reduced-motion: reduce)");
  let mood: Mood = "awake";
  let draw: ReturnType<typeof createDraw> = null;
  let seen = false;
  let frame = 0;
  let drawnAt = -Infinity;

  function step(now: number): void {
    frame = requestAnimationFrame(step);
    if (now - drawnAt < FRAME_MS - EARLY_MS) return;
    drawnAt = now;
    draw?.(motion.step(now, mood));
  }

  function unmount(): void {
    gone.abort();
    observer.disconnect();
    cancelAnimationFrame(frame);
    canvas.remove();
    delete holder.dataset.drawn;
  }

  // The shader is built the first time the mascot is on screen.
  function start(): boolean {
    if (draw) return true;
    holder.append(canvas);
    draw = createDraw(canvas);
    if (draw) holder.dataset.drawn = "true";
    else unmount();
    return draw !== null;
  }

  function update(): void {
    cancelAnimationFrame(frame);
    if (gone.signal.aborted || !seen || document.visibilityState !== "visible" || !start()) return;
    if (calm()) draw?.(stillPose(mood));
    else frame = requestAnimationFrame(step);
  }

  const observer = new IntersectionObserver((entries) => {
    seen = entries.at(-1)?.isIntersecting === true;
    update();
  });
  const { signal } = gone;
  observer.observe(holder);
  still.addEventListener("change", update, { signal });
  document.addEventListener("visibilitychange", update, { signal });
  canvas.addEventListener("webglcontextlost", unmount, { signal });
  holder.addEventListener("pointerdown", () => motion.touch(performance.now()), { signal });
  followPointer((event) => {
    if (seen) motion.lookAt(...direction(holder, event), performance.now());
  }, signal);
  return {
    setMood(next) {
      if (next === mood) return;
      mood = next;
      if (calm()) update();
    },
    talk: (ms) => motion.talk(ms, performance.now()),
    unmount,
  };
}
