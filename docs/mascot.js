// The BeatDock mascot in 3D: one fragment shader on a small canvas, no library.
// It looks at the pointer or the last touch, blinks, sleeps, talks, closes its eyes under the pointer, and dances for 5 seconds when clicked, or until the next click.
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

const MAX_SIDE = 520; // drawn pixels: the shader costs per pixel, and past this the extra sharpness does not show
const FRAME_MS = 31; // about 30 fps: every second frame at 60 Hz
const DANCE_MS = 5000;
const REST = { x: 0, y: 0, blink: 0, bob: 0, smile: 0, tilt: 0, talk: 0 };

function startProgram(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.bindAttribLocation(program, 0, "p");
  gl.linkProgram(program);
  return program;
}

// Asking for the link status blocks the page until the driver is done, so wait for it where the browser can tell.
async function linked(gl, program) {
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  while (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
    await new Promise((done) => setTimeout(done, 30));
  }
  return gl.getProgramParameter(program, gl.LINK_STATUS);
}

function painter(gl, program) {
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(["size", "look", "blink", "bob", "smile", "tilt", "talk"].map((n) => [n, gl.getUniformLocation(program, n)]));
  return (s) => {
    const { width, height } = gl.canvas;
    gl.viewport(0, 0, width, height);
    gl.uniform2f(at.size, width, height);
    gl.uniform2f(at.look, s.x, s.y);
    for (const n of ["blink", "bob", "smile", "tilt", "talk"]) gl.uniform1f(at[n], s[n]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

// The face over time: call the result once per frame, about 30 times a second, to get the next pose.
function animator(canvas) {
  const look = { x: 0, y: 0, tx: 0, ty: 0 };
  let seenAt = -1e9, blinkAt = 1500, happy = 0, petted = false, danceUntil = 0, groove = 0, talkUntil = 0, talk = 0, sleepy = 0;
  const watch = (e) => {
    const r = canvas.getBoundingClientRect();
    const dx = e.clientX - r.left - r.width / 2, dy = e.clientY - r.top - r.height / 2;
    const far = Math.hypot(dx, dy) + r.width;
    look.tx = (dx / far) * 0.95;
    look.ty = (dy / far) * 0.7;
    seenAt = performance.now();
  };
  addEventListener("pointermove", watch, { passive: true });
  addEventListener("pointerdown", watch, { passive: true });
  canvas.addEventListener("pointerenter", () => (petted = true));
  canvas.addEventListener("pointerleave", () => (petted = false));
  canvas.addEventListener("click", () => {
    const now = performance.now();
    danceUntil = now < danceUntil ? 0 : now + DANCE_MS;
  });
  const follow = (now) => {
    if (now - seenAt > 4000) { look.tx = Math.sin(now / 1900) * 0.35; look.ty = Math.sin(now / 2700) * 0.12; }
    look.x += (look.tx - look.x) * 0.17;
    look.y += (look.ty - look.y) * 0.17;
  };
  const blinking = (now) => {
    if (now > blinkAt + 200) blinkAt = now + (Math.random() < 0.2 ? 120 : 1800 + Math.random() * 3200);
    const phase = (now - blinkAt) / 200;
    return phase > 0 && phase < 1 ? Math.sin(phase * Math.PI) : 0;
  };
  const feel = (now) => {
    const mood = canvas.dataset.mood; // "sleep" or nothing
    happy += ((petted ? 1 : 0) - happy) * 0.28;
    groove += ((now < danceUntil ? 1 : 0) - groove) * 0.12;
    sleepy += ((mood === "sleep" ? 1 : 0) - sleepy) * 0.12;
    const syllable = now < talkUntil ? Math.max(0, Math.sin(now / 62) * 0.6 + Math.sin(now / 97) * 0.5) : 0;
    talk += (syllable - talk) * 0.58;
  };
  const pose = (now) => {
    follow(now);
    feel(now);
    const beat = now / 520 * Math.PI; // half a turn per beat, about 115 bpm
    const nod = Math.abs(Math.sin(beat));
    const y = look.y * (1 - sleepy) + (0.05 + nod * 0.2) * groove + 0.22 * sleepy;
    return {
      x: look.x * (1 - sleepy) + Math.sin(beat / 2) * 0.22 * groove,
      y,
      blink: Math.max(blinking(now), happy, sleepy, groove > 0.5 && (now % 9000) > 6200 ? 1 : 0),
      smile: Math.max(happy, groove * 0.6),
      tilt: Math.sin(now / 1500) * 0.03 + Math.sin(beat) * 0.13 * groove,
      bob: Math.sin(now / 900) * 0.025 - nod * 0.07 * groove + talk * 0.02 + Math.min(0.15, Math.max(0, y) * 0.5), // rises as it looks down, or the canvas cuts the microphone
      talk,
    };
  };
  return { pose, talk: (ms) => (talkUntil = performance.now() + ms) };
}

// Draws only while the canvas is on screen and the tab is visible; one still picture under reduced motion.
function run(canvas, draw, pose) {
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let raf = 0, last = 0, onScreen = false, stopped = false;
  const frame = (now) => {
    raf = requestAnimationFrame(frame);
    if (now - last < FRAME_MS) return;
    last = now;
    draw(pose(now));
  };
  const update = () => {
    cancelAnimationFrame(raf);
    if (stopped || !onScreen || document.hidden) return;
    if (still.matches) draw(REST);
    else raf = requestAnimationFrame(frame);
  };
  const fit = () => {
    const scale = Math.min(devicePixelRatio || 1, 2, MAX_SIDE / Math.max(canvas.clientWidth, canvas.clientHeight, 1));
    canvas.width = Math.round(canvas.clientWidth * scale);
    canvas.height = Math.round(canvas.clientHeight * scale);
    if (!stopped && canvas.width) draw(still.matches ? REST : pose(performance.now()));
  };
  new ResizeObserver(fit).observe(canvas);
  new IntersectionObserver((entries) => { onScreen = entries.at(-1).isIntersecting; update(); }).observe(canvas);
  document.addEventListener("visibilitychange", update);
  still.addEventListener("change", update);
  fit();
  return () => { stopped = true; update(); };
}

// Resolves once the face is drawn, or with nothing when WebGL cannot draw it. `onLost` runs if the context goes away later.
export async function mountMascot(canvas, onLost) {
  const gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return;
  const program = startProgram(gl);
  if (!(await linked(gl, program))) return;
  const face = animator(canvas);
  const stop = run(canvas, painter(gl, program), face.pose);
  canvas.addEventListener("webglcontextlost", () => { stop(); onLost(); });
  return { talk: face.talk };
}
