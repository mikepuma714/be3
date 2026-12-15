#!/usr/bin/env node
/**
 * Build BE3 blog HTML from content/be3/blog/*.md
 *
 * Weekly workflow:
 *   1. Add a markdown file under content/be3/blog/<slug>.md (see README)
 *   2. Run: node scripts/build-blog.mjs
 *   3. Commit the markdown + generated tenants/be3/blog/*.html + sitemap.xml
 *
 * Zero npm dependencies — safe for this static Vercel project.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CONTENT_DIR = path.join(ROOT, 'content/be3/blog');
const OUT_DIR = path.join(ROOT, 'tenants/be3/blog');
const SITEMAP_PATH = path.join(ROOT, 'tenants/be3/sitemap.xml');
const SITE = 'https://joinc21be3.com';

function parseFrontmatter(raw) {
  if (!raw.startsWith('---')) {
    throw new Error('Missing frontmatter');
  }
  const end = raw.indexOf('\n---', 3);
  if (end === -1) throw new Error('Unclosed frontmatter');
  const fm = raw.slice(3, end).trim();
  const body = raw.slice(end + 4).replace(/^\s+/, '');
  const meta = {};
  for (const line of fm.split('\n')) {
    const m = line.match(/^(\w+):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    meta[m[1]] = v;
  }
  return { meta, body };
}

function escapeHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Minimal Markdown → HTML for our article style. */
function mdToHtml(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;
  let inUl = false;
  let inOl = false;
  let skipTitle = true; // first H1 is used in the page template

  const closeLists = () => {
    if (inUl) { out.push('</ul>'); inUl = false; }
    if (inOl) { out.push('</ol>'); inOl = false; }
  };

  const inline = (text) => {
    let t = escapeHtml(text);
    t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
    return t;
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith('```')) {
      closeLists();
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith('```')) {
        buf.push(escapeHtml(lines[i]));
        i++;
      }
      out.push(`<pre><code>${buf.join('\n')}</code></pre>`);
      i++;
      continue;
    }

    if (line.startsWith('# ')) {
      closeLists();
      if (skipTitle) { skipTitle = false; i++; continue; }
      out.push(`<h1>${inline(line.slice(2))}</h1>`);
      i++; continue;
    }
    if (line.startsWith('## ')) {
      closeLists();
      const text = line.slice(3);
      const id = slugify(text);
      out.push(`<h2 id="${id}">${inline(text)}</h2>`);
      i++; continue;
    }
    if (line.startsWith('### ')) {
      closeLists();
      const text = line.slice(4);
      const id = slugify(text);
      out.push(`<h3 id="${id}">${inline(text)}</h3>`);
      i++; continue;
    }

    if (/^---+$/.test(line.trim())) {
      closeLists();
      out.push('<hr>');
      i++; continue;
    }

    const ul = line.match(/^[-*] (.+)$/);
    if (ul) {
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${inline(ul[1])}</li>`);
      i++; continue;
    }

    const ol = line.match(/^\d+\. (.+)$/);
    if (ol) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) { out.push('<ol>'); inOl = true; }
      out.push(`<li>${inline(ol[1])}</li>`);
      i++; continue;
    }

    if (line.trim() === '') {
      closeLists();
      i++; continue;
    }

    closeLists();
    // Collect paragraph
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() !== '' && !/^#{1,3} /.test(lines[i]) && !/^[-*] /.test(lines[i]) && !/^\d+\. /.test(lines[i]) && !/^---+$/.test(lines[i].trim()) && !lines[i].startsWith('```')) {
      para.push(lines[i]);
      i++;
    }
    const joined = para.join(' ').trim();
    if (joined.startsWith('*') && joined.endsWith('*') && !joined.startsWith('**')) {
      out.push(`<p class="article-note"><em>${inline(joined.slice(1, -1))}</em></p>`);
    } else {
      out.push(`<p>${inline(joined)}</p>`);
    }
  }
  closeLists();
  return out.join('\n');
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 80);
}

function extractFaqs(bodyHtml, bodyMd) {
  // Prefer structured FAQ from markdown ### questions under ## Frequently asked questions
  const faqStart = bodyMd.search(/^## Frequently asked questions\s*$/m);
  if (faqStart === -1) return [];
  const section = bodyMd.slice(faqStart);
  const faqs = [];
  const re = /^### (.+)\n\n([\s\S]*?)(?=\n### |\n## |\n---|\n\*$|$)/gm;
  let m;
  // skip the heading line
  const fromHeading = section.replace(/^## Frequently asked questions\s*\n+/, '');
  while ((m = re.exec(fromHeading)) !== null) {
    const q = m[1].trim();
    const a = m[2].trim().replace(/\n+/g, ' ');
    faqs.push({ question: q, answer: a });
  }
  return faqs;
}

function navHtml(active = '') {
  const link = (href, label, key) =>
    `<a href="${href}"${active === key ? ' class="active"' : ''}>${label}</a>`;
  return `<!-- ======== NAVIGATION ======== -->
<nav class="nav" id="nav">
  <a href="/" class="nav-logo">
    <img src="/public/images/century%2021%20be3%20(7).png" alt="Century 21 BE3" class="nav-logo-img">
  </a>
  <div class="nav-links">
    ${link('/compensation', 'Compensation')}
    ${link('/training', 'Training')}
    ${link('/technology', 'Technology')}
    ${link('/marketing', 'Marketing')}
    ${link('/culture', 'Culture')}
    ${link('/blog', 'Blog', 'blog')}
    ${link('/contact', 'Contact')}
    <a href="/signup" class="nav-cta">Join BE3</a>
  </div>
  <button class="nav-hamburger" id="hamburger" aria-label="Toggle menu">
    <span></span><span></span><span></span>
  </button>
</nav>
<div class="nav-drawer" id="navDrawer">
  <a href="/">Home</a>
  <a href="/compensation">Compensation</a>
  <a href="/training">Training</a>
  <a href="/technology">Technology</a>
  <a href="/marketing">Marketing</a>
  <a href="/culture">Culture</a>
  <a href="/blog">Blog</a>
  <a href="/signup" class="nav-cta-mobile">Join BE3 &rarr;</a>
</div>`;
}

function footerHtml() {
  return `<!-- ======== FOOTER ======== -->
<footer class="footer">
  <div class="container">
    <div class="footer-grid">
      <div class="footer-brand">
        <div class="footer-logo-text">CENTURY 21 <span>BE3</span></div>
        <p class="footer-tagline">
          BE Empowered. BE Educated. BE Encouraged. We're here to help the daring build
          legendary real estate businesses and live extraordinary lives.
        </p>
        <div class="footer-social">
          <a href="#" class="social-link" aria-label="Facebook">f</a>
          <a href="#" class="social-link" aria-label="Instagram">ig</a>
          <a href="#" class="social-link" aria-label="YouTube">yt</a>
          <a href="#" class="social-link" aria-label="LinkedIn">in</a>
        </div>
      </div>
      <div>
        <div class="footer-heading">Explore</div>
        <div class="footer-links">
          <a href="/compensation">Compensation</a>
          <a href="/training">Training</a>
          <a href="/technology">Technology</a>
          <a href="/marketing">Marketing</a>
          <a href="/culture">Culture</a>
          <a href="/blog">Blog</a>
        </div>
      </div>
      <div>
        <div class="footer-heading">Company</div>
        <div class="footer-links">
          <a href="/culture#about">About Us</a>
          <a href="/culture#rp">Regional Presidents</a>
          <a href="/culture#areas">Service Areas</a>
          <a href="/contact">Contact Us</a>
          <a href="/signup">Join BE3</a>
        </div>
      </div>
      <div>
        <div class="footer-heading">Contact</div>
        <div class="footer-links">
          <a href="mailto:MikePuma@c21be.com">MikePuma@c21be.com</a>
          <a href="/contact">Schedule An Interview</a>
          <a href="/culture#areas">Florida Statewide</a>
          <a href="https://joinc21be3.com" target="_blank" rel="noopener">joinc21be3.com</a>
        </div>
      </div>
    </div>
    <div class="footer-bottom">
      <p>&copy; 2026 Century 21 BE3. All rights reserved.</p>
      <p>Century 21 BE3 &middot; Agent recruiting in Florida</p>
    </div>
  </div>
</footer>
<script src="/js/main.js"></script>`;
}

function formatDisplayDate(iso) {
  const d = new Date(iso + 'T12:00:00Z');
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

function articlePage(meta, bodyMd) {
  const canonical = meta.canonical || `${SITE}/blog/${meta.slug}`;
  const bodyHtml = mdToHtml(bodyMd);
  const faqs = extractFaqs(bodyHtml, bodyMd);
  const title = meta.title;
  const description = meta.description;
  const date = meta.date;
  const author = meta.author || 'Century 21 BE3';

  const faqEntities = faqs.map((f) => ({
    '@type': 'Question',
    name: f.question,
    acceptedAnswer: {
      '@type': 'Answer',
      text: f.answer.replace(/\*\*/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
    },
  }));

  const jsonLd = [
    {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: title,
      description,
      datePublished: date,
      dateModified: date,
      author: { '@type': 'Organization', name: author },
      publisher: {
        '@type': 'Organization',
        name: 'Century 21 BE3',
        url: SITE,
      },
      mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
      inLanguage: 'en-US',
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: 'Blog', item: `${SITE}/blog` },
        { '@type': 'ListItem', position: 3, name: title, item: canonical },
      ],
    },
  ];

  if (faqEntities.length) {
    jsonLd.push({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqEntities,
    });
  }

  const jsonLdBlocks = jsonLd
    .map((obj) => `<script type="application/ld+json">\n${JSON.stringify(obj, null, 2)}\n</script>`)
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} &mdash; Century 21 BE3</title>
  <meta name="description" content="${escapeHtml(description)}">
  <link rel="canonical" href="${escapeHtml(canonical)}">

  <meta property="og:type" content="article">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  <meta property="og:url" content="${escapeHtml(canonical)}">
  <meta property="og:site_name" content="Century 21 BE3">
  <meta property="og:image" content="${SITE}/public/images/century%2021%20be3%20(14).png">
  <meta property="article:published_time" content="${escapeHtml(date)}">
  <meta property="article:author" content="${escapeHtml(author)}">

  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(title)}">
  <meta name="twitter:description" content="${escapeHtml(description)}">

  <link rel="icon" type="image/png" href="/public/images/century%2021%20be3%20(14).png">
  <link rel="apple-touch-icon" href="/public/images/century%2021%20be3%20(14).png">
  <link rel="stylesheet" href="/css/styles.css">
  ${jsonLdBlocks}
</head>
<body>

${navHtml('blog')}

<section class="page-hero page-hero-blog" data-parallax-section>
  <div class="page-hero-bg" data-parallax="0.3"
    style="background-image: url('/public/images/sold.png')">
  </div>
  <div class="page-hero-overlay"></div>
  <div class="container page-hero-content">
    <div class="page-hero-eyebrow">Century 21 BE3 Blog</div>
    <h1>${escapeHtml(title)}</h1>
    <p class="page-hero-sub article-byline">
      By ${escapeHtml(author)} &middot; ${formatDisplayDate(date)}
    </p>
  </div>
</section>

<article class="section section-dark article-section">
  <div class="container-narrow">
    <nav class="breadcrumbs" aria-label="Breadcrumb">
      <a href="/">Home</a>
      <span aria-hidden="true">/</span>
      <a href="/blog">Blog</a>
      <span aria-hidden="true">/</span>
      <span>${escapeHtml(title)}</span>
    </nav>
    <div class="article-body">
${bodyHtml}
    </div>
    <div class="article-cta">
      <p>Ready to talk about whether Century 21 BE3 is the right fit?</p>
      <div class="hero-actions">
        <a href="/contact" class="btn btn-gold btn-lg">Schedule An Interview</a>
        <a href="/signup" class="btn btn-outline-white btn-lg">Join BE3</a>
      </div>
    </div>
  </div>
</article>

${footerHtml()}
</body>
</html>
`;
}

function indexPage(posts) {
  const cards = posts
    .map(
      (p) => `      <a class="blog-card reveal" href="/blog/${p.meta.slug}">
        <div class="blog-card-meta">${formatDisplayDate(p.meta.date)} &middot; ${escapeHtml(p.meta.author || 'Century 21 BE3')}</div>
        <h2 class="blog-card-title">${escapeHtml(p.meta.title)}</h2>
        <p class="blog-card-excerpt">${escapeHtml(p.meta.description)}</p>
        <span class="blog-card-link">Read article &rarr;</span>
      </a>`
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Blog &mdash; Century 21 BE3</title>
  <meta name="description" content="Guides for Florida real estate agents choosing a brokerage, building a career, and understanding how licensing works. From Century 21 BE3.">
  <link rel="canonical" href="${SITE}/blog">

  <meta property="og:type" content="website">
  <meta property="og:title" content="Blog — Century 21 BE3">
  <meta property="og:description" content="Guides for Florida real estate agents choosing a brokerage and building a career.">
  <meta property="og:url" content="${SITE}/blog">
  <meta property="og:site_name" content="Century 21 BE3">
  <meta property="og:image" content="${SITE}/public/images/century%2021%20be3%20(14).png">

  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="Blog — Century 21 BE3">
  <meta name="twitter:description" content="Guides for Florida real estate agents choosing a brokerage and building a career.">

  <link rel="icon" type="image/png" href="/public/images/century%2021%20be3%20(14).png">
  <link rel="apple-touch-icon" href="/public/images/century%2021%20be3%20(14).png">
  <link rel="stylesheet" href="/css/styles.css">
</head>
<body>

${navHtml('blog')}

<section class="page-hero" data-parallax-section>
  <div class="page-hero-bg" data-parallax="0.3"
    style="background-image: url('/public/images/sold.png')">
  </div>
  <div class="page-hero-overlay"></div>
  <div class="container page-hero-content">
    <div class="page-hero-eyebrow">Resources</div>
    <h1>The <span class="text-gold">Century 21 BE3</span><br>Blog</h1>
    <p class="page-hero-sub">
      Plain-language guides for newly licensed and soon-to-be-licensed Florida agents
      who want to choose a brokerage carefully.
    </p>
  </div>
</section>

<section class="section section-dark">
  <div class="container">
    <div class="blog-grid">
${cards}
    </div>
  </div>
</section>

${footerHtml()}
</body>
</html>
`;
}

function buildSitemap(posts) {
  const staticPages = [
    { loc: `${SITE}/`, priority: '1.0' },
    { loc: `${SITE}/compensation`, priority: '0.8' },
    { loc: `${SITE}/training`, priority: '0.8' },
    { loc: `${SITE}/technology`, priority: '0.8' },
    { loc: `${SITE}/marketing`, priority: '0.8' },
    { loc: `${SITE}/culture`, priority: '0.8' },
    { loc: `${SITE}/contact`, priority: '0.8' },
    { loc: `${SITE}/signup`, priority: '0.8' },
    { loc: `${SITE}/blog`, priority: '0.9' },
  ];

  const urls = [
    ...staticPages.map(
      (p) => `  <url>
    <loc>${p.loc}</loc>
    <changefreq>weekly</changefreq>
    <priority>${p.priority}</priority>
  </url>`
    ),
    ...posts.map(
      (p) => `  <url>
    <loc>${SITE}/blog/${p.meta.slug}</loc>
    <lastmod>${p.meta.date}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.8</priority>
  </url>`
    ),
  ];

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
}

function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const files = fs.readdirSync(CONTENT_DIR).filter((f) => f.endsWith('.md') && !f.startsWith('_'));
  const posts = files.map((f) => {
    const raw = fs.readFileSync(path.join(CONTENT_DIR, f), 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    if (!meta.slug || !meta.title || !meta.date) {
      throw new Error(`${f} needs slug, title, and date in frontmatter`);
    }
    return { file: f, meta, body };
  });

  posts.sort((a, b) => (a.meta.date < b.meta.date ? 1 : -1));

  for (const post of posts) {
    const html = articlePage(post.meta, post.body);
    const out = path.join(OUT_DIR, `${post.meta.slug}.html`);
    fs.writeFileSync(out, html);
    console.log('Wrote', path.relative(ROOT, out));
  }

  const index = indexPage(posts);
  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), index);
  console.log('Wrote tenants/be3/blog/index.html');

  fs.writeFileSync(SITEMAP_PATH, buildSitemap(posts));
  console.log('Wrote tenants/be3/sitemap.xml');
}

main();
