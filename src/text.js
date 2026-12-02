// Tokenizing shared by compiler and router.
const STOP = new Set(`a an the and or of to in on for with by from at as is are be this that these those it its
use used using when you your need needs want wants any all into via vs not no do does can will should must
etc e g eg ie such also more most other like just only than then them they their there here what which who how
skill skills agent agents claude code user users task tasks help helps make makes build builds create creates
based including include includes work works working new add adds get gets set sets run runs time way about
before after during over under up down out one two three per each every whenever trigger triggers activate
activates invoke invokes proactively expert specialist specialized master mastery`.split(/\s+/));

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#.\-\s]/g, ' ')
    .split(/[\s\-.]+/)
    .map((t) => t.replace(/^[^a-z0-9]+|[^a-z0-9+#]+$/g, ''))
    .filter((t) => t.length > 1 && !STOP.has(t) && !/^\d+$/.test(t))
    .map(stem);
}

// Tiny suffix stemmer: enough to match "animations"/"animation", "testing"/"test".
export function stem(t) {
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('es') && /(ss|sh|ch|x)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}
