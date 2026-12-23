import type { MetadataRoute } from 'next';

import { getSiteUrl } from '@/lib/sitemap';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: [
          'GPTBot',
          'ChatGPT-User',
          'ClaudeBot',
          'anthropic-ai',
          'CCBot',
          'Google-Extended',
          'PerplexityBot',
          'Bytespider',
          // Meta's AI crawlers. facebookexternalhit builds link previews for
          // shared pages, so it stays allowed.
          'meta-externalagent',
          'meta-webindexer',
        ],
        disallow: '/',
      },
      {
        // SEO backlink and brand-monitoring crawlers, not search engines.
        // Awario documents AwarioSmartBot and AwarioRssBot, but crawls as
        // AwarioBot.
        userAgent: [
          'SERankingBacklinksBot',
          'SemrushBot',
          'AwarioBot',
          'AwarioSmartBot',
          'AwarioRssBot',
        ],
        disallow: '/',
      },
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api'],
      },
    ],
    sitemap: `${getSiteUrl()}/sitemap.xml`,
  };
}
