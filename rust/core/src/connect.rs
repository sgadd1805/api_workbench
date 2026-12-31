//! Opening a connection: DNS, TCP, an HTTP proxy's tunnel and TLS, with the time each took.
//! Stands in for main/network.js. TLS is the operating system's own (native-tls), so certificates that a company
//! installed on the computer are trusted without choosing a CA file.
use base64::{Engine, engine::general_purpose::STANDARD};
use native_tls::{Certificate, Identity, TlsConnector};
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use std::{io, net::SocketAddr, time::{Duration, Instant}};
use tokio::{io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt}, net::TcpStream, task::JoinSet};
use url::{Host, Url};

/// An environment's Network settings, as the page sends them.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase", default)]
pub struct Network {
    pub ca_file: Option<String>,
    pub insecure: Option<bool>,
    pub cert_file: Option<String>,
    pub key_file: Option<String>,
    pub pfx_file: Option<String>,
    pub passphrase: Option<String>,
    pub proxy: Option<String>,
    pub http2: Option<bool>,
}

fn given(s: &Option<String>) -> Option<&str> { s.as_deref().filter(|s| !s.is_empty()) }

impl Network {
    pub fn proxy(&self) -> Result<Option<Url>, String> {
        given(&self.proxy).map(|p| Url::parse(p).map_err(|_| format!("Invalid proxy address: {p}"))).transpose()
    }
}

pub trait Io: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}
pub type Stream = Box<dyn Io>;

/// Milliseconds since the start of the request at which each step was over.
#[derive(Clone, Copy, Debug, Default)]
pub struct Marks { pub lookup: f64, pub connect: f64, pub secure: f64 }

pub fn since(t0: Instant) -> f64 { t0.elapsed().as_secs_f64() * 1000.0 }

/// Node's names for what went wrong, which people know from the Electron app and search for.
pub fn io_error(what: &str, addr: &str, err: &io::Error) -> String {
    let code = match err.kind() {
        io::ErrorKind::ConnectionRefused => "ECONNREFUSED",
        io::ErrorKind::ConnectionReset => "ECONNRESET",
        io::ErrorKind::TimedOut => "ETIMEDOUT",
        io::ErrorKind::HostUnreachable => "EHOSTUNREACH",
        io::ErrorKind::NetworkUnreachable => "ENETUNREACH",
        io::ErrorKind::BrokenPipe => "EPIPE",
        _ => return format!("{what} {addr}").trim_end().to_string() + &format!(": {err}"),
    };
    format!("{what} {code} {addr}").trim_end().to_string()
}

/// Tries a host's addresses in turn, starting the next after 250 ms, so one that never answers doesn't hold it up.
async fn connect_any(addrs: Vec<SocketAddr>) -> Result<TcpStream, String> {
    let mut tries = JoinSet::new();
    let mut rest = addrs.into_iter();
    let mut error = String::from("no address");
    let mut next = rest.next();
    loop {
        if let Some(a) = next.take() {
            tries.spawn(async move { TcpStream::connect(a).await.map_err(|e| io_error("connect", &a.to_string(), &e)) });
        }
        let more = rest.len() > 0;
        tokio::select! {
            done = tries.join_next() => match done {
                Some(Ok(Ok(s))) => return Ok(s),
                Some(Ok(Err(e))) => { error = e; next = rest.next(); if next.is_none() && tries.is_empty() { return Err(error); } }
                Some(Err(e)) => error = e.to_string(),
                None => return Err(error),
            },
            _ = tokio::time::sleep(Duration::from_millis(250)), if more => next = rest.next(),
        }
    }
}

pub fn proxy_auth(proxy: &Url) -> Option<String> {
    let plain = |s: &str| percent_decode_str(s).decode_utf8_lossy().into_owned();
    (!proxy.username().is_empty())
        .then(|| format!("Basic {}", STANDARD.encode(format!("{}:{}", plain(proxy.username()), plain(proxy.password().unwrap_or(""))))))
}

async fn tunnel(tcp: &mut TcpStream, proxy: &Url, target: &str) -> Result<(), String> {
    let auth = proxy_auth(proxy).map(|a| format!("proxy-authorization: {a}\r\n")).unwrap_or_default();
    let failed = |e: io::Error| format!("Proxy {}: {e}", host_port(proxy));
    tcp.write_all(format!("CONNECT {target} HTTP/1.1\r\nhost: {target}\r\n{auth}Connection: keep-alive\r\n\r\n").as_bytes()).await.map_err(failed)?;
    // One byte at a time: what follows the head belongs to the TLS connection.
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() > 64 * 1024 { return Err(format!("Proxy {}: the answer is too long", host_port(proxy))); }
        head.push(tcp.read_u8().await.map_err(failed)?);
    }
    let status = String::from_utf8_lossy(&head).split(' ').nth(1).unwrap_or("").to_string();
    if status == "200" { Ok(()) } else { Err(format!("Proxy refused CONNECT to {target}: HTTP {status}")) }
}

pub fn port(url: &Url) -> u16 { url.port_or_known_default().unwrap_or(80) }
pub fn host_port(url: &Url) -> String {
    let host = url.host_str().unwrap_or("");
    match url.port() { Some(p) => format!("{host}:{p}"), None => host.to_string() }
}

fn read(path: &str, what: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| if e.kind() == io::ErrorKind::NotFound { format!("{what} not found: {path}") } else { format!("{what}: {path}: {e}") })
}

fn tls(net: &Network) -> Result<TlsConnector, String> {
    let mut b = TlsConnector::builder();
    if let Some(ca) = given(&net.ca_file) {
        for c in Certificate::stack_from_pem(&read(ca, "CA certificate file")?).map_err(|e| format!("CA certificate file: {e}"))? { b.add_root_certificate(c); }
    }
    if net.insecure == Some(true) { b.danger_accept_invalid_certs(true).danger_accept_invalid_hostnames(true); }
    if let Some(pfx) = given(&net.pfx_file) {
        let id = Identity::from_pkcs12(&read(pfx, "Client certificate (PFX)")?, net.passphrase.as_deref().unwrap_or(""));
        b.identity(id.map_err(|e| format!("Client certificate (PFX): {e}"))?);
    } else if let Some(cert) = given(&net.cert_file) {
        let key = read(net.key_file.as_deref().unwrap_or(""), "Client key")?;
        if String::from_utf8_lossy(&key).contains("ENCRYPTED") {
            return Err("Client key: keys with a passphrase don't work in the Rust version yet. Use a PFX file, which can have one.".into());
        }
        let id = Identity::from_pkcs8(&read(cert, "Client certificate")?, &key);
        b.identity(id.map_err(|e| format!("Client certificate: {e} (the key has to start with \"BEGIN PRIVATE KEY\")"))?);
    }
    if net.http2 == Some(true) { b.request_alpns(&["h2"]); }
    b.build().map_err(|e| e.to_string())
}

/// Certificate failures get a pointer to the settings that fix them.
fn tls_error(err: native_tls::Error) -> String {
    let text = err.to_string().trim_end_matches('.').to_string();
    let about = text.to_lowercase();
    if ["certificate", "trust", "hostname", "cert_", "key usage"].iter().any(|w| about.contains(w)) {
        format!("{text}. The server's certificate isn't trusted: add its CA file, or tick \"Ignore certificate errors\", in the environment's Network settings.")
    } else { text }
}

/// → the connection to url's server, ready for a request, and the address it went to. Plain http through a proxy ends at the proxy.
pub async fn open(url: &Url, net: &Network, t0: Instant) -> Result<(Stream, String, Marks), String> {
    let proxy = net.proxy()?;
    let to = proxy.as_ref().unwrap_or(url);
    let addrs: Vec<SocketAddr> = match to.host() {
        Some(Host::Ipv4(ip)) => vec![(ip, port(to)).into()],
        Some(Host::Ipv6(ip)) => vec![(ip, port(to)).into()],
        Some(Host::Domain(name)) => tokio::net::lookup_host((name, port(to))).await.map_err(|_| format!("getaddrinfo ENOTFOUND {name}"))?.collect(),
        None => return Err("The address has no host".into()),
    };
    let mut marks = Marks { lookup: since(t0), ..Default::default() };
    let mut tcp = connect_any(addrs).await.map_err(|e| if proxy.is_some() { format!("Proxy {}: {e}", host_port(to)) } else { e })?;
    let _ = tcp.set_nodelay(true);
    let remote = tcp.peer_addr().map(|a| a.ip().to_string()).unwrap_or_default();
    if url.scheme() != "https" {
        marks.connect = since(t0); marks.secure = marks.connect;
        return Ok((Box::new(tcp), remote, marks));
    }
    let host = url.host_str().unwrap_or("").trim_matches(['[', ']']);
    if let Some(p) = &proxy { tunnel(&mut tcp, p, &format!("{}:{}", url.host_str().unwrap_or(""), port(url))).await?; }
    marks.connect = since(t0);
    let tls = tokio_native_tls::TlsConnector::from(tls(net)?).connect(host, tcp).await.map_err(tls_error)?;
    if net.http2 == Some(true) && tls.get_ref().negotiated_alpn().ok().flatten().as_deref() != Some(b"h2") {
        return Err("The server doesn't offer HTTP/2: turn it off in the environment's Network settings".into());
    }
    marks.secure = since(t0);
    Ok((Box::new(tls), remote, marks))
}
