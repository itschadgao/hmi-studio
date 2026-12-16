use serde::Deserialize;
use serde_json::json;
use tauri::{Url, webview::PlatformWebview};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT, ICoreWebView2_22,
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    },
    WebMessageReceivedEventHandler, WebResourceRequestedEventHandler, take_pwstr,
};
use windows_core::{HSTRING, Interface, PWSTR, w};

#[derive(Deserialize)]
struct FileRequest {
    hmi_bridge: String,
    id: u32,
}

pub fn attach(
    view: PlatformWebview,
    origin: &Url,
    renderer_token: String,
) -> windows_core::Result<()> {
    // These COM interfaces are obtained and used on the WebView2 UI thread.
    unsafe {
        let browser = view.controller().CoreWebView2()?;
        let filter = HSTRING::from(format!("{}api/hmi/*", origin.as_str()));
        browser
            .cast::<ICoreWebView2_22>()?
            .AddWebResourceRequestedFilterWithRequestSourceKinds(
                &filter,
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT,
            )?;
        let allowed_origin = origin.origin();
        let header = HSTRING::from(renderer_token);
        let mut request_registration = 0;
        browser.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let request = args.Request()?;
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                if Url::parse(&take_pwstr(uri)).is_ok_and(|url| url.origin() == allowed_origin) {
                    request
                        .Headers()?
                        .SetHeader(w!("X-HMIStudio-Renderer"), &header)?;
                }
                Ok(())
            })),
            &mut request_registration,
        )?;

        let allowed_origin = origin.origin();
        let mut file_registration = 0;
        browser.add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                let (Some(sender), Some(args)) = (sender, args) else {
                    return Ok(());
                };
                let mut source = PWSTR::null();
                args.Source(&mut source)?;
                if !Url::parse(&take_pwstr(source)).is_ok_and(|url| url.origin() == allowed_origin)
                {
                    return Ok(());
                }
                let mut message = PWSTR::null();
                if args.TryGetWebMessageAsString(&mut message).is_err() {
                    return Ok(());
                }
                let Ok(request) = serde_json::from_str::<FileRequest>(&take_pwstr(message)) else {
                    return Ok(());
                };
                if request.hmi_bridge != "file-path" {
                    return Ok(());
                }
                let path = (|| -> windows_core::Result<String> {
                    let objects = args
                        .cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?
                        .AdditionalObjects()?;
                    let file = objects.GetValueAtIndex(0)?.cast::<ICoreWebView2File>()?;
                    let mut path = PWSTR::null();
                    file.Path(&mut path)?;
                    Ok(take_pwstr(path))
                })()
                .unwrap_or_default();
                let reply = json!({ "hmi_bridge": "file-path", "id": request.id, "path": path });
                sender.PostWebMessageAsJson(&HSTRING::from(reply.to_string()))?;
                Ok(())
            })),
            &mut file_registration,
        )?;

        // Older profiles can serve a fresh cached "/" before a request reaches the gateway.
        // Move only the entry document to a new cache key, leaving the origin and API filters intact.
        let mut entry = origin.clone();
        entry.set_query(Some("shell=tauri"));
        browser.Navigate(&HSTRING::from(entry.as_str()))
    }
}
