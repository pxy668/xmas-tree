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

  /* 主题色板：金框渐变色随树主题变化（保持金属质感） */
  var THEMES = {
    gold:  { hi:"#fbe9b1", mid:"#d9ae52", dark:"#7c5718", core:"#f0d17c", edge:"#b98c33", deep:"#5c3f10", line:"#4a320c", shi:"rgba(255,244,200,.9)", shi2:"rgba(190,140,50,.18)", inn:"#1f1305", paper:"#f7efdb" },
    ice:   { hi:"#cfe6fa", mid:"#8db8da", dark:"#3d6f92", core:"#a8cde9", edge:"#5f93b8", deep:"#274a68", line:"#1a3550", shi:"rgba(210,236,255,.95)", shi2:"rgba(90,150,195,.22)", inn:"#0b1d2b", paper:"#eef5fb" },
    rose:  { hi:"#f9c8d6", mid:"#e294ab", dark:"#8a3f55", core:"#eda7bc", edge:"#c96f88", deep:"#5c2636", line:"#3f1a25", shi:"rgba(255,214,228,.95)", shi2:"rgba(200,105,135,.24)", inn:"#1f0d14", paper:"#fbeff2" },
    green:  { hi:"#e8d9a0", mid:"#c2a35a", dark:"#6e521c", core:"#dcc07c", edge:"#a58134", deep:"#4d370f", line:"#33250a", shi:"rgba(240,220,170,.9)", shi2:"rgba(160,120,45,.2)", inn:"#160f04", paper:"#f2ead6" }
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
              y: 0.16 + (i % 5) / 5 * 0.68 + (a - 0.5) * 0.03,
              rad: 0.86 + (a - 0.5) * 0.10,          // 世界半径（树面略探出）
              angle: (i / Math.max(1, list.length)) * Math.PI * 2 + 0.45 + (a - 0.5) * 0.5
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
        var w = 0.195 * f.r * (1 + 0.24 * depthScale) * (1 + sp * 0.55);
        var hh = w / it.aspect;
        row.push({ index: i, it: it, x: px, y: py, w: w, h: hh, depth: depth, scale: depthScale, alpha: alpha, sp: sp });
        screens.push({ index: i, x: px, y: py, depth: depth });
      }
      /* 深度排序：远的先画（深 z 更靠后） */
      row.sort(function (a, b) { return a.depth - b.depth; });

      for (var r = 0; r < row.length; r++) {
        var it2 = row[r];
        var img = it2.it.img;
        /* 背面镜像+淡化的"翻过树"效果 */
        ctx.save();
        ctx.globalAlpha = it2.alpha;
        var mirrored = it2.depth < -0.02;
        var cx = it2.x;
        if (mirrored) {
          ctx.translate(cx, it2.y);
          ctx.scale(-1, 1);
          ctx.translate(-cx, -it2.y);
        }
        this.drawGoldFrame(ctx, it2.x, it2.y, it2.w, it2.h, it2.depth, it2.it.img);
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
     */
    drawGoldFrame: function (ctx, x, y, w, h, depth, img) {
      var P = this.themePalette();
      var bw = Math.max(6, w * 0.10);           // 框宽（加厚）
      var fr = 4;
      var l = x - w / 2, t = y - h / 2;

      ctx.save();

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

      /* 5) 奶油白底 + 照片 cover */
      ctx.fillStyle = P.paper;
      ctx.fillRect(pl + 2, pt + 2, pw - 4, ph - 4);
      if (img) {
        var coverW = pw - 4, coverH = ph - 4;
        var iw = img.width || 1, ih = img.height || 1;
        var scale = Math.max(coverW / iw, coverH / ih);
        var dw = iw * scale, dh = ih * scale;
        ctx.drawImage(img, pl + 2 + (coverW - dw) / 2, pt + 2 + (coverH - dh) / 2, dw, dh);
      }

      /* 6) 玻璃反光斜带 */
      ctx.save();
      ctx.globalAlpha = .20;
      ctx.beginPath();
      roundRect(ctx, gl, gt, inner, inh, 3);
      ctx.clip();
      var rg = ctx.createLinearGradient(x - w, y - h * 1.2, x + w, y + h);
      rg.addColorStop(0, "rgba(255,255,255,.95)");
      rg.addColorStop(.30, "rgba(255,255,255,0)");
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