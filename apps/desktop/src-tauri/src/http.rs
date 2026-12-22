//! The HTTP bridge behind `http_fetch`. Redirects are followed here rather than by reqwest, so that
//! every hop is checked against the plugin's approved hosts and credentials stay with their origin.

use std::collections::HashMap;
use std::net::ToSocketAddrs;
use std::sync::Arc;
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, CONTENT_LENGTH, CONTENT_TYPE, LOCATION};
use reqwest::{Method, StatusCode, Url};
use vastitecture_shell as shell;

const MAX_BYTES: usize = 25 * 1024 * 1024;
const MAX_REDIRECTS: usize = 10;

/// reqwest sends no User-Agent by default, and some APIs (GitHub's among them) refuse requests without one.
const USER_AGENT: &str = concat!("Vastitecture/", env!("CARGO_PKG_VERSION"));

#[derive(serde::Serialize, Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub text: String,
}

/// Resolves names as usual but drops cloud metadata addresses, so a harmless-looking name that
/// points at one cannot be used to reach it.
struct GuardedResolver;

impl Resolve for GuardedResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let host = name.as_str().to_string();
            let found = tauri::async_runtime::spawn_blocking(move || (host.as_str(), 0).to_socket_addrs().map(|a| a.collect::<Vec<_>>())).await??;
            let safe: Vec<_> = found.into_iter().filter(|a| !shell::is_metadata_ip(a.ip())).collect();
            if safe.is_empty() {
                return Err("the name resolves to no address this app may contact".into());
            }
            Ok(Box::new(safe.into_iter()) as Addrs)
        })
    }
}

/// The one client for all calls, so connections are reused.
pub fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none())
        .dns_resolver(Arc::new(GuardedResolver))
        .build()
}

fn check_url(url: &Url, allow_hosts: Option<&[String]>) -> Result<(), String> {
    shell::validate_http_url(url.as_str())?;
    let host = url.host_str().unwrap_or_default();
    if shell::is_metadata_host(host) {
        return Err(format!("Refusing to contact {host}: cloud metadata addresses are blocked"));
    }
    match allow_hosts {
        Some(allowed) if !shell::host_allowed(allowed, host) => Err(format!("This plugin is not allowed to contact {host}")),
        _ => Ok(()),
    }
}

/// Where a redirect response leads, if it is one.
fn redirect_target(status: StatusCode, headers: &HeaderMap, from: &Url) -> Result<Option<Url>, String> {
    if !matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
        return Ok(None);
    }
    let Some(location) = headers.get(LOCATION) else { return Ok(None) };
    let location = String::from_utf8_lossy(location.as_bytes());
    from.join(&location).map(Some).map_err(|e| format!("{} redirected to an invalid address: {e}", from.host_str().unwrap_or_default()))
}

/// Send a request and follow its redirects. `allow_hosts` holds a plugin's approved hosts: the first
/// address and every redirect must be one of them. The caller's headers are sent on only within the
/// same origin, because a key can be in any of them (`DD-API-KEY`, `X-Api-Key`…).
pub async fn fetch(
    client: &reqwest::Client,
    url: &str,
    method: Option<String>,
    headers: HashMap<String, String>,
    mut body: Option<String>,
    allow_hosts: Option<&[String]>,
) -> Result<HttpResponse, String> {
    shell::validate_http_url(url)?;
    let mut url = Url::parse(url.trim()).map_err(|e| format!("Invalid address: {e}"))?;
    let mut method = Method::from_bytes(method.as_deref().unwrap_or("GET").as_bytes()).map_err(|e| e.to_string())?;
    let mut sent = HeaderMap::new();
    for (k, v) in headers {
        sent.append(HeaderName::from_bytes(k.as_bytes()).map_err(|e| e.to_string())?, HeaderValue::from_str(&v).map_err(|e| e.to_string())?);
    }
    check_url(&url, allow_hosts)?;
    let mut hops = 0;
    let mut res = loop {
        let mut req = client.request(method.clone(), url.clone()).headers(sent.clone());
        if let Some(b) = &body {
            req = req.body(b.clone());
        }
        let res = req.send().await.map_err(|e| shell::error_chain(&e))?;
        let Some(next) = redirect_target(res.status(), res.headers(), &url)? else { break res };
        hops += 1;
        if hops > MAX_REDIRECTS {
            return Err(format!("Stopped after {MAX_REDIRECTS} redirects"));
        }
        let host = next.host_str().unwrap_or_default();
        check_url(&next, allow_hosts).map_err(|e| format!("Redirected to {host}. {e}"))?;
        if url.scheme() == "https" && next.scheme() != "https" {
            return Err(format!("Refusing a redirect from https to an unencrypted address on {host}"));
        }
        // As browsers do: 303 always continues with GET, 301 and 302 after a POST; 307 and 308 repeat the request.
        let status = res.status().as_u16();
        if (status == 303 && method != Method::HEAD) || (matches!(status, 301 | 302) && method == Method::POST) {
            method = Method::GET;
            body = None;
            sent.remove(CONTENT_TYPE);
            sent.remove(CONTENT_LENGTH);
        }
        if next.origin() != url.origin() {
            let keep = [ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE];
            sent = keep.into_iter().filter_map(|k| sent.get(&k).cloned().map(|v| (k, v))).collect();
        }
        url = next;
    };
    let status = res.status().as_u16();
    let headers = res.headers().iter().map(|(k, v)| (k.to_string(), v.to_str().unwrap_or("").to_string())).collect();
    let mut buf = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| shell::error_chain(&e))? {
        if buf.len().saturating_add(chunk.len()) > MAX_BYTES {
            return Err(format!("Response exceeded {MAX_BYTES} byte limit"));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(HttpResponse { status, headers, text: String::from_utf8_lossy(&buf).into_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;

    /// A server that answers each path with (status, Location) and records the requests it got.
    fn serve(routes: Vec<(&'static str, u16, String)>) -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(vec![]));
        let log = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                stream.set_read_timeout(Some(Duration::from_millis(200))).unwrap();
                let (mut req, mut buf) = (String::new(), [0; 4096]);
                loop {
                    let n = stream.read(&mut buf).unwrap_or(0);
                    req.push_str(&String::from_utf8_lossy(&buf[..n]));
                    let want = req.to_ascii_lowercase().split("content-length: ").nth(1).and_then(|r| r.lines().next()?.trim().parse::<usize>().ok()).unwrap_or(0);
                    if n == 0 || req.split_once("\r\n\r\n").is_some_and(|(_, b)| b.len() >= want) {
                        break;
                    }
                }
                let path = req.split(' ').nth(1).unwrap_or_default().to_string();
                log.lock().unwrap().push(req.to_ascii_lowercase());
                let (status, location) = routes.iter().find(|r| r.0 == path).map(|r| (r.1, r.2.as_str())).unwrap_or((200, ""));
                let loc = if location.is_empty() { String::new() } else { format!("Location: {location}\r\n") };
                let _ = write!(stream, "HTTP/1.1 {status} X\r\n{loc}Content-Length: 2\r\nConnection: close\r\n\r\nok");
            }
        });
        (port, seen)
    }

    fn get(url: &str, allow: Option<&[&str]>) -> Result<HttpResponse, String> {
        send(url, "GET", None, allow)
    }

    fn send(url: &str, method: &str, body: Option<&str>, allow: Option<&[&str]>) -> Result<HttpResponse, String> {
        let allow: Option<Vec<String>> = allow.map(|a| a.iter().map(|s| s.to_string()).collect());
        let headers = HashMap::from([("DD-API-KEY".to_string(), "k3y".to_string()), ("Accept".into(), "application/json".into())]);
        // No proxy: the test servers are on this machine.
        let client = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).dns_resolver(Arc::new(GuardedResolver)).build().unwrap();
        tauri::async_runtime::block_on(fetch(&client, url, Some(method.into()), headers, body.map(str::to_string), allow.as_deref()))
    }

    #[test]
    fn the_first_address_must_be_an_approved_host() {
        let (port, seen) = serve(vec![]);
        let url = format!("http://127.0.0.1:{port}/");
        assert!(get(&url, Some(&["api.example.com"])).unwrap_err().contains("not allowed to contact 127.0.0.1"));
        assert!(get(&url, Some(&[])).is_err());
        assert!(seen.lock().unwrap().is_empty());
        assert_eq!(get(&url, Some(&["127.0.0.1"])).unwrap().text, "ok");
        assert_eq!(get(&url, None).unwrap().status, 200);
    }

    #[test]
    fn a_redirect_to_another_host_is_refused_before_it_is_contacted() {
        let (other, seen) = serve(vec![]);
        let (port, _) = serve(vec![("/go", 302, format!("http://localhost:{other}/"))]);
        let url = format!("http://127.0.0.1:{port}/go");
        assert!(get(&url, Some(&["127.0.0.1"])).unwrap_err().contains("Redirected to localhost"));
        assert!(seen.lock().unwrap().is_empty());
        assert_eq!(get(&url, Some(&["127.0.0.1", "localhost"])).unwrap().status, 200);
    }

    #[test]
    fn keys_in_headers_stay_with_their_origin() {
        let (other, seen_other) = serve(vec![]);
        let (port, seen) = serve(vec![("/same", 302, "/end".into()), ("/cross", 307, format!("http://127.0.0.1:{other}/"))]);
        get(&format!("http://127.0.0.1:{port}/same"), None).unwrap();
        assert!(seen.lock().unwrap().iter().all(|r| r.contains("dd-api-key: k3y")));
        assert_eq!(seen.lock().unwrap().len(), 2);
        get(&format!("http://127.0.0.1:{port}/cross"), None).unwrap();
        let other = seen_other.lock().unwrap();
        assert!(!other[0].contains("k3y") && other[0].contains("accept: application/json"), "{}", other[0]);
    }

    #[test]
    fn redirects_change_the_method_as_browsers_do_and_end() {
        let (port, seen) = serve(vec![("/303", 303, "/end".into()), ("/307", 307, "/end".into()), ("/loop", 302, "/loop".into())]);
        let url = |p: &str| format!("http://127.0.0.1:{port}{p}");
        send(&url("/303"), "POST", Some("payload"), None).unwrap();
        send(&url("/307"), "POST", Some("payload"), None).unwrap();
        {
            let seen = seen.lock().unwrap();
            assert!(seen[1].starts_with("get /end") && !seen[1].contains("payload"));
            assert!(seen[3].starts_with("post /end") && seen[3].contains("payload"));
        }
        assert!(get(&url("/loop"), None).unwrap_err().contains("10 redirects"));
    }

    #[test]
    fn cloud_metadata_is_out_of_reach_directly_and_through_redirects() {
        for url in ["http://169.254.169.254/latest/meta-data/", "http://2852039166/", "http://[::ffff:a9fe:a9fe]/", "http://metadata.google.internal/"] {
            assert!(get(url, Some(&["*"])).unwrap_err().contains("metadata"), "{url}");
        }
        let (port, _) = serve(vec![("/", 302, "http://169.254.169.254/".into())]);
        assert!(get(&format!("http://127.0.0.1:{port}/"), None).unwrap_err().contains("metadata"));
    }
}
