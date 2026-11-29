/* 星愿圣诞 · 照片层（Canvas 2D，适配 ice 系列单文件树）
 * 照片以树上锚点分布，随树自转（复用宿主 project 投影），支持
 * 树形/散开插值、深度排序、命中检测（点击/捏合开照片）。
 * 用法：
 *   const layer = new PhotoLayer();
 *   layer.setPhotos([{id, src, caption}]);
 *   在宿主每帧 draw 后调用 layer.draw(f, 画布ctx)；
 *   点击时 layer.hitTest(x, y, f) 返回 {index, dist}。
 */
(function (global) {
  "use strict";

  function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
  function loadImage(src, fallback) {
    return new Promise(function (resolve) {
      var img = new Image();
      var done = function (ok) { resolve(ok ? img : null); };
      img.onload = function () { done(true); };
      img.onerror = function () {
        if (fallback) { loadImage(fallback).then(resolve); } else { done(false); }
      };
      img.crossOrigin = "anonymous";
      img.src = src;
    });
  }
  /* 简易 hash，让照片角度/高度带一点随机错落 */
  function hash(str) {
    var h = 2166136261 >>> 0, i;
    for (i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i); h = Math.imul(h, 16777619);
    }
    return (h >>> 0) / 4294967295;
  }

  function PhotoLayer() {
    this.items = [];        // {id, img, caption, aspect, anchor:{y,rad,angle}}
    this.screens = [];      // 每帧最新屏幕坐标 {index,x,y,depth,scale,alpha}
    this.spread = 0;        // 0 树上 / 1 散开
    this.targetSpread = 0;
    this.pointer = null;    // {x,y} 0-1 屏，命中检测用
    this.theme = "gold";    // 金框配色主题：gold | ice | rose | green
  }

  /* 主题色板：统一为原版星愿圣诞的香槟金相框（#c9aa69 系）
   * 三棵树同一配色，纸底同样是原版奶油白 #e8e1cf */
  var THEMES = {
    gold:  { hi:"#e4cc94", mid:"#c9aa69", dark:"#8a6c35", core:"#d8b878", edge:"#a88a50", deep:"#5c4620", line:"#3f341a", shi:"rgba(255,240,205,.9)", shi2:"rgba(170,130,70,.2)", inn:"#201709", paper:"#e8e1cf" },
    ice:   { hi:"#e4cc94", mid:"#c9aa69", dark:"#8a6c35", core:"#d8b878", edge:"#a88a50", deep:"#5c4620", line:"#3f341a", shi:"rgba(255,240,205,.9)", shi2:"rgba(170,130,70,.2)", inn:"#201709", paper:"#e8e1cf" },
    rose:  { hi:"#e4cc94", mid:"#c9aa69", dark:"#8a6c35", core:"#d8b878", edge:"#a88a50", deep:"#5c4620", line:"#3f341a", shi:"rgba(255,240,205,.9)", shi2:"rgba(170,130,70,.2)", inn:"#201709", paper:"#e8e1cf" },
    green: { hi:"#e4cc94", mid:"#c9aa69", dark:"#8a6c35", core:"#d8b878", edge:"#a88a50", deep:"#5c4620", line:"#3f341a", shi:"rgba(255,240,205,.9)", shi2:"rgba(170,130,70,.2)", inn:"#201709", paper:"#e8e1cf" }
  };

  PhotoLayer.prototype = {
    setTheme: function (name) {
      if (THEMES[name]) this.theme = name;
    },
    themePalette: function () {
      return THEMES[this.theme] || THEMES.gold;
    },
    setPhotos: function (list) {
      var self = this;
      if (!Array.isArray(list)) list = [];
      this.items = [];
      this.screens = [];
      var jobs = list.map(function (p, i) {
        return loadImage(p.src || "", p.fallbackSrc).then(function (img) {
          if (!img) return;
          var a = hash(p.id || String(i));
          self.items.push({
            id: p.id,
            img: img,
            caption: p.caption || "",
            aspect: img.width && img.height ? img.width / img.height : 0.8,
            anchor: {
              y: 0.18 + (i % 4) / 4 * 0.62 + (a - 0.5) * 0.03,
              rad: 0.9 + (a - 0.5) * 0.08,          // 世界半径（树面略探出）
              /* 集中在一个面向观众的扇区（-0.9 ~ +0.9 rad），保证正面可见 */
              angle: -0.9 + (i % 3 + 0.5) / Math.max(3, 1) * 1.8 + (a - 0.5) * 0.22
            },
            scatter: {
              x: (a - 0.5) * 1.9,
              y: (a - 0.5) * 1.15 - 0.12,
              z: (a - 0.5) * 1.2
            }
          });
        });
      });
      return Promise.all(jobs).then(function () { return self; });
    },

    /* 传入 f（宿主坐标对象，含 yaw/cos/sin/cx/base/r/h/unit）
     * 以及画布 ctx（已设置好 1:1 CSS 像素变换）。 */
    draw: function (f, ctx) {
      var self = this;
      this.spread += (this.targetSpread - this.spread) * 0.09;
      var sp = this.spread;
      var items = this.items, screens = [];
      if (!items.length) { this.screens = screens; return; }

      /* 计算每张照片的屏幕位置与深度 */
      var row = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i], an = it.anchor, sc = it.scatter;
        /* 树形：绕 Y 旋转，角度=树 yaw + 锚点角；散开：偏移 */
        var rz = an.rad * (1 - sp) + (0.5 + sc.x * sp);
        var ry = (an.y * (1 - sp) + (0.5 + sc.y * sp));
        var rz2 = (Math.sin(an.angle) * (1 - sp) * 0.15) + sc.z * sp * 1.1; /* 纵向散开微扰 */
        var x = Math.cos(an.angle) * rz;
        var zz = Math.sin(an.angle) * rz * (1 - sp * 0.6);
        /* 用宿主投影近似：投影函数以世界坐标(x, y, z)输入 */
        var across = x * f.cos + zz * f.sin;
        var depth = zz * f.cos - x * f.sin;
        var px = f.cx + across * f.r * (1 + depth * (0.055 + f.parallax));
        var py = f.base - ry * f.h + depth * f.r * (0.178 + (0.5 - ry) * 0.078 + f.pitch);
        var d = sp > 0.05 ? (depth + 0.55 * Math.sin(an.angle)) : depth;
        var depthScale = 0.82 + 0.18 * clamp(d + 1, 0, 1);
        var alpha = 0.55 + 0.45 * clamp(d + 1, 0, 1);
        var w = 0.30 * f.r * (1 + 0.24 * depthScale) * (1 + sp * 0.55);
        var hh = w / it.aspect;
        row.push({ index: i, it: it, x: px, y: py, w: w, h: hh, depth: depth, scale: depthScale, alpha: alpha, sp: sp });
        screens.push({ index: i, x: px, y: py, depth: depth });
      }
      /* 深度排序：远的先画（深 z 更靠后） */
      row.sort(function (a, b) { return a.depth - b.depth; });

      for (var r = 0; r < row.length; r++) {
        var it2 = row[r];
        var img = it2.it.img;
        /* 正面照片完全不透明（清晰真实）；背面转过去的才淡+镜像 */
        var isBack = it2.depth < -0.02;
        ctx.save();
        ctx.globalAlpha = isBack ? 0.5 : 1;
        var mirrored = isBack;
        var cx = it2.x;
        if (mirrored) {
          ctx.translate(cx, it2.y);
          ctx.scale(-1, 1);
          ctx.translate(-cx, -it2.y);
        }
        /* hover 金色光圈：指针靠近某张照片时，该卡片亮金框提示可点 */
        var isHover = this.hit && this.hit.index === it2.index;
        this.drawGoldFrame(ctx, it2.x, it2.y, it2.w, it2.h, it2.depth, it2.it.img, isHover);
        ctx.restore();
      }
      this.screens = screens;
      /* 命中检测：外壳通过 setPointer 注入指针像素坐标，
         张掌/捏合手势命中某张照片时调用 hitTest */
      if (this.pointerPx) {
        var pt = this.pointerPx, best = null;
        for (var k = 0; k < screens.length; k++) {
          var s = screens[k];
          var dx = s.x - pt.x, dy = s.y - pt.y;
          var d2 = Math.hypot(dx, dy);
          var item = items[s.index];
          if (!item) continue;
          var cardW = 0.155 * f.r * 1.35;
          if (d2 < cardW && (!best || d2 < best.d)) best = { index: s.index, d: d2 };
        }
        this.hit = best;
      }
    },

    /* 主题色金属相框：
     * 厚重金框(主题色渐变+斜边高光+描边) → 深色内衬 → 照片 → 玻璃反光
     * hover/hit 时外圈亮起金色光圈，提示"可打开"
     */
    drawGoldFrame: function (ctx, x, y, w, h, depth, img, isHover) {
      var P = this.themePalette();
      var bw = Math.max(6, w * 0.10);           // 框宽（加厚）
      var fr = 4;
      var l = x - w / 2, t = y - h / 2;

      ctx.save();

      /* 0) hover 外圈发光（暖金晕圈） */
      if (isHover) {
        ctx.shadowColor = "rgba(228,201,142,.95)";
        ctx.shadowBlur = 26;
        ctx.strokeStyle = "rgba(255,240,200,.9)";
        ctx.lineWidth = 2.4;
        roundRect(ctx, l - 4, t - 4, w + 8, h + 8, fr + 3);
        ctx.stroke();
      }

      /* 1) 主题色金属投影 */
      ctx.shadowColor = "rgba(0,0,0,.6)";
      ctx.shadowBlur = 16;
      ctx.shadowOffsetY = 5;
      var g = ctx.createLinearGradient(0, t, 0, t + h);
      g.addColorStop(0, P.hi);
      g.addColorStop(.15, P.mid);
      g.addColorStop(.40, P.dark);
      g.addColorStop(.52, P.core);
      g.addColorStop(.72, P.edge);
      g.addColorStop(1, P.deep);
      ctx.fillStyle = g;
      roundRect(ctx, l, t, w, h, fr);
      ctx.fill();
      ctx.shadowColor = "transparent";

      /* 2) 外框描边（深色） */
      ctx.strokeStyle = P.line;
      ctx.lineWidth = 1.2;
      roundRect(ctx, l + .6, t + .6, w - 1.2, h - 1.2, fr);
      ctx.stroke();

      /* 3) 内沿斜边（左上高光 → 右下阴影） */
      var inner = w - bw * 2, inh = h - bw * 2;
      var gl = x - inner / 2, gt = y - inh / 2;
      var g2 = ctx.createLinearGradient(gl, gt, gl + inner, gt + inh);
      g2.addColorStop(0, P.shi);
      g2.addColorStop(.20, P.shi2);
      g2.addColorStop(.72, "rgba(40,30,10,.22)");
      g2.addColorStop(1, "rgba(20,12,4,.6)");
      ctx.fillStyle = g2;
      roundRect(ctx, gl, gt, inner, inh, 3);
      ctx.fill();

      /* 4) 内衬暗边 */
      var pl = gl + 5, pt = gt + 5, pw = inner - 10, ph = inh - 10;
      ctx.fillStyle = P.inn;
      ctx.fillRect(pl, pt, pw, ph);

      /* 5) 奶油白纸底 + 照片（照片近满铺，仅 4% 细边，清晰真实） */
      ctx.fillStyle = P.paper;
      ctx.fillRect(pl + 2, pt + 2, pw - 4, ph - 4);
      if (img) {
        var padX = (pw - 4) * .04, padY = (ph - 4) * .04;
        var coverW = pw - 4 - padX * 2, coverH = ph - 4 - padY * 2;
        var iw = img.width || 1, ih = img.height || 1;
        var scale = Math.max(coverW / iw, coverH / ih);   /* cover 充满纸底 */
        var dw = iw * scale, dh = ih * scale;
        ctx.save();
        ctx.beginPath();
        ctx.rect(pl + 2 + (pw - 4 - coverW) / 2, pt + 2 + (ph - 4 - coverH) / 2, coverW, coverH);
        ctx.clip();
        ctx.drawImage(img, pl + 2 + (pw - 4 - dw) / 2, pt + 2 + (ph - 4 - dh) / 2, dw, dh);
        ctx.restore();
      }

      /* 6) 玻璃反光（极淡，只在边缘，不遮照片） */
      ctx.save();
      ctx.globalAlpha = .06;
      ctx.beginPath();
      roundRect(ctx, gl, gt, inner, inh, 3);
      ctx.clip();
      var rg = ctx.createLinearGradient(x - w, y - h * 1.2, x + w, y + h);
      rg.addColorStop(0, "rgba(255,255,255,.5)");
      rg.addColorStop(.25, "rgba(255,255,255,0)");
      rg.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = rg;
      ctx.fillRect(x - w, y - h, w * 2, h * 2.2);
      ctx.restore();

      /* 7) 左上高光弧 + 四角高光点 */
      ctx.globalAlpha = .5;
      ctx.strokeStyle = P.shi;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(l + 8, t + 2.4);
      ctx.lineTo(x + w / 2 - 10, t + 2.4);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = P.shi;
      ctx.beginPath();
      ctx.arc(x - w / 2 + bw * .55, y - h / 2 + bw * .55, 1.6, 0, 7);
      ctx.arc(x + w / 2 - bw * .55, y - h / 2 + bw * .55, 1.2, 0, 7);
      ctx.arc(x - w / 2 + bw * .55, y + h / 2 - bw * .55, 1.2, 0, 7);
      ctx.fill();
      ctx.restore();
    },

    /* 供宿主的 tap/hitTest：输入屏幕像素坐标，返回命中照片 index 或 -1 */
    hitTest: function (px, py, f) {
      var best = null, i;
      for (i = 0; i < this.screens.length; i++) {
        var s = this.screens[i];
        var d = Math.hypot(s.x - px, s.y - py);
        var item = this.items[s.index];
        if (!item) continue;
        var cardW = 0.155 * f.r * 1.5;
        if (d < cardW && (!best || d < best.d)) best = { index: s.index, d: d };
      }
      return best ? best.index : -1;
    },

    /* 手势：张掌散开 / 握拳聚拢 */
    setTargetSpread: function (sp) { this.targetSpread = sp; },

    /* 暴露当前照片屏幕坐标供外部（外壳）手势捏合开照片用 */
    getScreens: function () { return this.screens.slice(); },

    count: function () { return this.items.length; }
  };

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  global.PhotoLayer = PhotoLayer;
  global.loadImage = loadImage;
})(typeof window !== "undefined" ? window : globalThis);