use serde::Deserialize;
use serde_json::json;
use std::sync::mpsc::Sender;
use tauri::{Url, webview::PlatformWebview};
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
        COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_DOCUMENT, ICoreWebView2_2, ICoreWebView2_7,
        ICoreWebView2_22, ICoreWebView2Environment6,
        ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
    },
    PrintToPdfCompletedHandler, WebMessageReceivedEventHandler, WebResourceRequestedEventHandler, take_pwstr,
};
use windows_core::{HSTRING, Interface, PWSTR, w};

#[derive(Deserialize)]
struct FileRequest {
    hmi_bridge: String,
    id: u32,
}

/// Prints on the WebView2 UI thread and reports once the file is written.
pub fn print_to_pdf(view: PlatformWebview, path: &str, done: Sender<Result<(), String>>) {
    let reply = done.clone();
    let started = (|| -> windows_core::Result<()> {
        unsafe {
            let browser = view.controller().CoreWebView2()?;
            let settings = browser
                .cast::<ICoreWebView2_2>()?
                .Environment()?
                .cast::<ICoreWebView2Environment6>()?
                .CreatePrintSettings()?;
            // A4 landscape in inches. The margins match the @page rule of the print layout.
            settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE)?;
            settings.SetPageWidth(8.27)?;
            settings.SetPageHeight(11.69)?;
            settings.SetMarginTop(0.47)?;
            settings.SetMarginBottom(0.55)?;
            settings.SetMarginLeft(0.51)?;
            settings.SetMarginRight(0.51)?;
            settings.SetShouldPrintBackgrounds(true)?;
            settings.SetShouldPrintHeaderAndFooter(false)?;
            browser.cast::<ICoreWebView2_7>()?.PrintToPdf(
                &HSTRING::from(path),
                &settings,
                &PrintToPdfCompletedHandler::create(Box::new(move |result, written| {
                    let _ = reply.send(match result {
                        Ok(()) if written => Ok(()),
                        Ok(()) => Err("文件可能正在其他程序中打开，请关闭后重试".into()),
                        Err(error) => Err(error.message()),
                    });
                    Ok(())
                })),
            )
        }
    })();
    if let Err(error) = started {
        let _ = done.send(Err(error.message()));
    }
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
