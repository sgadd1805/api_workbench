'use strict';
// Files that usually hold secrets, by name.
const SECRET = /^(\.env(\..*)?|\.netrc|\.pgpass|\.npmrc|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|jks|keystore|kdbx))$/i;
// Also those that may: not shown when every file is (main/fileindex-worker.js), while local history still keeps them.
const MAYBE = /^(\.git-credentials|\.htpasswd|\.pypirc|\.dockercfg|_netrc|.*\.(env|ppk|asc|gpg|tfvars|tfstate)|(secrets?|credentials?|passwords?)([._-].*)?\.(ya?ml|json|properties|toml|ini|txt|xml|conf|cfg|csv)|credentials)$/i;
const nameOf = (p) => p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1);
const isSecretFile = (p) => SECRET.test(nameOf(p));
const mayHoldSecrets = (p) => isSecretFile(p) || MAYBE.test(nameOf(p));
module.exports = { isSecretFile, mayHoldSecrets };
