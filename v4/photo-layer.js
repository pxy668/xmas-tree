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
              y: 0.16 + (i % 5) / 5 * 0.66 + (a - 0.5) * 0.04,   /* 分散整棵树高度 */
              rad: 0.70 + (a - 0.5) * 0.10,          /* 树面半径（嵌进树身）*/
              /* 分散绕树一圈（不是挤正面），树自转时轮番出现在正面 */
              angle: (i / Math.max(1, list.length)) * Math.PI * 2 + (a - 0.5) * 0.7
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
        var w = 0.36 * f.r * (1 + 0.24 * depthScale) * (1 + sp * 0.55);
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
          var cardW = 0.20 * f.r * 1.35;
          if (d2 < cardW && (!best || d2 < best.d)) best = { index: s.index, d: d2 };
        }
        this.hit = best;
      }
    },

    /* 参考他人作品的卡片样式：圆角细金边 + 奶油白底 + 轻盈投影
     * hover 时外圈亮金色光圈提示可点 */
    drawGoldFrame: function (ctx, x, y, w, h, depth, img, isHover) {
      var P = this.themePalette();
      var fr = 10;                          /* 圆角半径（圆角卡片） */
      var l = x - w / 2, t = y - h / 2;

      ctx.save();

      /* 0) hover 金色光圈 */
      if (isHover) {
        ctx.shadowColor = "rgba(228,201,142,.95)";
        ctx.shadowBlur = 24;
        ctx.strokeStyle = "rgba(255,238,190,.95)";
        ctx.lineWidth = 2.6;
        roundRect(ctx, l - 5, t - 5, w + 10, h + 10, fr + 4);
        ctx.stroke();
      }

      /* 1) 卡片投影（轻盈） */
      ctx.shadowColor = "rgba(0,0,0,.5)";
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 4;

      /* 2) 奶油白卡片底（圆角） */
      ctx.fillStyle = P.paper;
      roundRect(ctx, l, t, w, h, fr);
      ctx.fill();
      ctx.shadowColor = "transparent";

      /* 3) 细金边（外圈 2px） */
      ctx.strokeStyle = P.mid;
      ctx.lineWidth = 2;
      roundRect(ctx, l + 1, t + 1, w - 2, h - 2, fr - 1);
      ctx.stroke();

      /* 4) 内衬细线（金边与照片之间一圈浅金） */
      ctx.strokeStyle = "rgba(168,138,80,.5)";
      ctx.lineWidth = 1;
      var inR = fr - 4;
      roundRect(ctx, l + 4, t + 4, w - 8, h - 8, Math.max(3, inR));
      ctx.stroke();

      /* 5) 照片（cover 居中，四周留细白边） */
      var pl = l + 5.5, pt = t + 5.5, pw = w - 11, ph = h - 11;
      if (img) {
        var iw = img.width || 1, ih = img.height || 1;
        var scale = Math.max(pw / iw, ph / ih);
        var dw = iw * scale, dh = ih * scale;
        ctx.save();
        ctx.beginPath();
        roundRect(ctx, pl, pt, pw, ph, Math.max(2, fr - 6));
        ctx.clip();
        ctx.drawImage(img, pl + (pw - dw) / 2, pt + (ph - dh) / 2, dw, dh);
        ctx.restore();
      }

      /* 6) 悬停时的顶部微高光（不遮照片） */
      if (isHover) {
        ctx.globalAlpha = .18;
        ctx.fillStyle = "rgba(255,244,200,.8)";
        ctx.beginPath();
        roundRect(ctx, l + 2, t + 2, w - 4, h * .35, fr - 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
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
        var cardW = 0.20 * f.r * 1.5;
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