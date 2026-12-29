// Which of a story's changed files to read first (main/stories.js): by what a file is called, and by the lines that changed in it.
// It's a guess that only orders the list: every file stays in it.
export const GENERATED = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Gemfile\.lock|Cargo\.lock|poetry\.lock|go\.sum|gradle\.lockfile)$|\.(min\.(js|css)|map|snap)$/;
const BUILT = /(^|\/)(dist|node_modules|generated|__generated__|generated-sources)\/|\.(g|generated|pb)\.\w+$|_pb2?\.\w+$/;
const TESTS = /(^|\/)(tests?|__tests__|e2e|cypress|testFixtures|androidTest|integrationTest)\/|(^|\/)test_[^/]*\.py$|(_test|_spec|\.test|\.spec|\.cy)\.\w+$|([A-Za-z0-9](Tests?|TestCase|Spec)|[a-z0-9]IT)\.(java|kt|kts|groovy|scala|cs|swift|php)$/;
const CODE = /\.(java|kts?|groovy|scala|[mc]?jsx?|[mc]?tsx?|vue|svelte|py|rb|go|rs|c|h|cc|cpp|hpp|cs|fs|vb|swift|mm?|php|pl|sh|bash|zsh|ps1|bat|cmd|lua|dart|exs?|cljs?|erl|hs|r)$/i;
const SPACES_MATTER = /\.(py|ya?ml|pug|jade|haml|sass|styl|coffee|fs|hs|slim)$|(^|\/)(Makefile|GNUmakefile)$|\.mk$/i; // indentation is part of what these say

// Why a file is folded away and not counted: 'tests' | 'generated' | 'spaces' | ''. onlySpaces: nothing but spaces changed in it
export function foldOf(path, { onlySpaces = false } = {}) {
  if (GENERATED.test(path) || BUILT.test(path)) return 'generated';
  if (TESTS.test(path)) return 'tests';
  return onlySpaces && !SPACES_MATTER.test(path) ? 'spaces' : '';
}

const wordsOf = (path) => path.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
const SECURITY = new Set('security auth authn authz authentication authorization oauth oauth2 login signin permission permissions role roles acl rbac jwt token tokens password passwords credential credentials secret secrets crypto encryption cors csrf sso saml env'.split(' '));
const SECURITY_LINE = /@(PreAuthorize|PostAuthorize|Secured|RolesAllowed|PermitAll|CrossOrigin)\b|\b(permitAll|hasRole|hasAnyRole|hasAuthority|hasAnyAuthority|csrf|rejectUnauthorized|InsecureSkipVerify|NODE_TLS_REJECT_UNAUTHORIZED|dangerouslySetInnerHTML)\b|\bverify\s*=\s*False\b|\beval\(/;
const DATABASE = /\.(sql|ddl|prisma|dbml)$|(^|\/)(migrations?|migrate|changelogs?|liquibase|flyway|alembic)\/|(^|\/)[^/]*changelog[^/]*\.(xml|ya?ml|json|groovy)$/i;
const DATABASE_LINE = /@(Query|Modifying|Column|JoinColumn|Table|Entity)\b|\b(jdbcTemplate|createNativeQuery|executeUpdate)\b|\b(INSERT INTO|DELETE FROM|ALTER TABLE|CREATE TABLE|DROP TABLE)\b/;
const COMMENT = /^\s*(\/\/|\/?\*|#(?!\w)|--|<!--)/;
const LOGIC_LINE = /\b(if|else|elif|for|foreach|while|switch|case|when|match|try|catch|except|finally|throw|throws|raise|return|await|yield|defer|assert)\b|=>|->|&&|\|\||\w\s*\(/;
const BUILD = /(^|\/)(pom\.xml|package\.json|go\.mod|Cargo\.toml|requirements[^/]*\.txt|pyproject\.toml|Gemfile|Dockerfile[^/]*|Jenkinsfile|docker-compose[^/]*|\.gitlab-ci\.yml)$|\.gradle(\.kts)?$|^\.github\//i;

// What a file is about → { kind, first: read it before the others }. lines: the changed lines, null when they weren't read
export function kindOf(path, lines = null) {
  if (/\.(md|mdx|txt|adoc|rst)$/i.test(path) && !BUILD.test(path)) return { kind: 'Docs', first: false };
  const said = (lines || []).filter((l) => !COMMENT.test(l)), code = CODE.test(path), any = (re) => said.some((l) => re.test(l));
  if (DATABASE.test(path) || (code && any(DATABASE_LINE))) return { kind: 'Database', first: true };
  if (!/\.(css|scss|less|svg)$/i.test(path) && (wordsOf(path).some((w) => SECURITY.has(w)) || (code && any(SECURITY_LINE)))) return { kind: 'Security', first: true };
  if (BUILD.test(path)) return { kind: 'Build', first: false };
  if (code) return !lines || any(LOGIC_LINE) ? { kind: 'Logic', first: true } : { kind: 'Code', first: false };
  if (/\.(ya?ml|json|xml|toml|ini|properties|conf|cfg|env)$/i.test(path)) return { kind: 'Settings', first: false };
  if (/\.(css|scss|less|sass|styl)$/i.test(path)) return { kind: 'Style', first: false };
  if (/\.(html?|jsp|hbs|ejs|twig|ftl)$/i.test(path)) return { kind: 'Page', first: false };
  return { kind: 'Other', first: false };
}
const ORDER = ['Database', 'Security', 'Logic'];
// The order to read files in: [{ path, kind, first }] → the same, sorted
export const inReadingOrder = (files) => [...files].sort((a, b) => (b.first - a.first) || (a.first ? ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) : 0) || (a.path < b.path ? -1 : 1));
