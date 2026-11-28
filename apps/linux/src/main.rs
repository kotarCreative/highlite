use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use gtk::gdk;
use gtk::gdk_pixbuf;
use gtk::glib;
use gtk::prelude::*;
use gtk::{
    Application, ApplicationWindow, Button, CssProvider, Image, Justification, Label, Orientation,
};
use highlite_desktop::config::DesktopPaths;
use highlite_desktop::relay::{RelayPoll, RelayProcess, locate_relay_binary};
use highlite_desktop::state::{Action, Phase, SharedState, Snapshot};
use highlite_desktop::tray::{self, HighliteTray};
use ksni::blocking::Handle;

const APP_ID: &str = "com.highlite.Highlite";
const APP_ICON: &[u8] = include_bytes!("../assets/icons/highlite-256.png");
const STATUS_ICON: &[u8] = include_bytes!("../assets/icons/highlite-128.png");
const CSS: &str = r#"
.highlite-root {
  background-color: #1d151a;
}
.highlite-title {
  color: #f8f5f2;
  font-size: 32px;
  font-weight: 700;
}
.highlite-status {
  color: #efff3d;
  font-size: 16px;
  font-weight: 600;
}
.highlite-detail {
  color: #cbbbc4;
  font-size: 13px;
}
.highlite-muted {
  color: #8f7f88;
  font-size: 12px;
}
button.highlite-primary {
  background-image: none;
  background-color: #efff3d;
  color: #241a20;
  border-radius: 8px;
  border-width: 0;
  padding: 9px 18px;
  font-weight: 700;
}
button.highlite-primary:hover {
  background-color: #f8ff73;
}
"#;

static SHUTDOWN_REQUESTED: AtomicBool = AtomicBool::new(false);

extern "C" fn request_shutdown(_signal: libc::c_int) {
    SHUTDOWN_REQUESTED.store(true, Ordering::Relaxed);
}

fn install_signal_handlers() {
    unsafe {
        libc::signal(
            libc::SIGTERM,
            request_shutdown as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGINT,
            request_shutdown as *const () as libc::sighandler_t,
        );
    }
}

struct Shell {
    application: Application,
    window: ApplicationWindow,
    status_label: Label,
    detail_label: Label,
    footer_label: Label,
    tray_note: Label,
    start_button: Button,
    stop_button: Button,
    restart_button: Button,
    quit_button: Button,
    paths: DesktopPaths,
    binary: Option<PathBuf>,
    shared: Arc<SharedState>,
    relay: RefCell<Option<RelayProcess>>,
    tray: RefCell<Option<Handle<HighliteTray>>>,
    last_ui_revision: Cell<u64>,
    last_tray_revision: Cell<u64>,
    ready_logged: Cell<bool>,
    quitting: Cell<bool>,
}

impl Shell {
    fn new(application: &Application) -> Result<Self, String> {
        install_css()?;
        let paths = DesktopPaths::from_environment()?;
        paths.prepare()?;
        let shared = SharedState::new();
        let binary = locate_relay_binary(None);

        let window = ApplicationWindow::builder()
            .application(application)
            .title("Highlite")
            .default_width(540)
            .default_height(460)
            .build();
        window.set_widget_name("highlite-window");
        window.style_context().add_class("highlite-root");
        if let Ok(pixbuf) = gdk_pixbuf::Pixbuf::from_read(APP_ICON) {
            window.set_icon(Some(&pixbuf));
        }

        let content = gtk::Box::new(Orientation::Vertical, 12);
        content.set_margin_top(36);
        content.set_margin_bottom(36);
        content.set_margin_start(36);
        content.set_margin_end(36);
        content.set_halign(gtk::Align::Center);
        content.set_valign(gtk::Align::Center);
        window.add(&content);

        if let Ok(pixbuf) = gdk_pixbuf::Pixbuf::from_read(STATUS_ICON) {
            let image = Image::from_pixbuf(Some(&pixbuf));
            image.set_pixel_size(96);
            content.add(&image);
        }

        let title = Label::new(None);
        title.set_markup("<span>Highlite</span>");
        title.style_context().add_class("highlite-title");
        content.add(&title);

        let status_label = Label::new(Some("Relay stopped"));
        status_label.style_context().add_class("highlite-status");
        status_label.set_justify(Justification::Center);
        content.add(&status_label);

        let detail_label = Label::new(Some("Start the local relay to begin capturing."));
        detail_label.style_context().add_class("highlite-detail");
        detail_label.set_line_wrap(true);
        detail_label.set_justify(Justification::Center);
        detail_label.set_max_width_chars(60);
        content.add(&detail_label);

        let controls = gtk::Box::new(Orientation::Horizontal, 8);
        controls.set_halign(gtk::Align::Center);
        controls.set_margin_top(8);

        let start_button = Button::with_label("Start Relay");
        start_button.style_context().add_class("highlite-primary");
        controls.add(&start_button);

        let stop_button = Button::with_label("Stop Relay");
        stop_button.set_visible(false);
        controls.add(&stop_button);

        let restart_button = Button::with_label("Restart Relay");
        restart_button.set_visible(false);
        controls.add(&restart_button);

        let quit_button = Button::with_label("Quit Highlite");
        controls.add(&quit_button);
        content.add(&controls);

        let tray_note = Label::new(Some(
            "Tray icon unavailable. Closing this window quits Highlite.",
        ));
        tray_note.style_context().add_class("highlite-muted");
        tray_note.set_line_wrap(true);
        tray_note.set_justify(Justification::Center);
        tray_note.set_max_width_chars(60);
        tray_note.set_visible(false);
        content.add(&tray_note);

        let footer_label = Label::new(Some(&format!(
            "Captures stay on this device: {}",
            paths.data_dir.display()
        )));
        footer_label.style_context().add_class("highlite-muted");
        footer_label.set_line_wrap(true);
        footer_label.set_justify(Justification::Center);
        footer_label.set_max_width_chars(60);
        footer_label.set_margin_top(18);
        footer_label.set_selectable(true);
        content.add(&footer_label);

        let tray = match tray::spawn(Arc::clone(&shared)) {
            Ok(handle) => {
                if !shared.tray_available() {
                    eprintln!(
                        "highlite-desktop: no StatusNotifierWatcher; tray icon unavailable and closing the window will quit"
                    );
                }
                Some(handle)
            }
            Err(error) => {
                eprintln!("highlite-desktop: tray unavailable: {error}");
                None
            }
        };
        Ok(Self {
            application: application.clone(),
            window,
            status_label,
            detail_label,
            footer_label,
            tray_note,
            start_button,
            stop_button,
            restart_button,
            quit_button,
            paths,
            binary,
            shared,
            relay: RefCell::new(None),
            tray: RefCell::new(tray),
            last_ui_revision: Cell::new(0),
            last_tray_revision: Cell::new(0),
            ready_logged: Cell::new(false),
            quitting: Cell::new(false),
        })
    }

    fn wire(self: &Rc<Self>) {
        let start = Rc::clone(self);
        self.start_button.connect_clicked(move |_| {
            start.start_relay_from_user();
        });

        let stop = Rc::clone(self);
        self.stop_button.connect_clicked(move |_| {
            stop.stop_relay();
        });

        let restart = Rc::clone(self);
        self.restart_button.connect_clicked(move |_| {
            restart.restart_relay();
        });

        let quit = Rc::clone(self);
        self.quit_button.connect_clicked(move |_| {
            quit.request_quit();
        });

        let close = Rc::clone(self);
        self.window.connect_delete_event(move |_, _| {
            if close.quitting.get() {
                return glib::Propagation::Proceed;
            }
            if close.shared.tray_available() {
                close.window.hide();
            } else {
                close.request_quit();
            }
            glib::Propagation::Stop
        });
    }

    fn open(self: &Rc<Self>) {
        self.window.present();
    }

    fn install_timer(self: &Rc<Self>) {
        let shell = Rc::clone(self);
        glib::timeout_add_local(Duration::from_millis(250), move || {
            if shell.quitting.get() {
                return glib::ControlFlow::Break;
            }
            if SHUTDOWN_REQUESTED.load(Ordering::Relaxed) {
                shell.request_quit();
                return glib::ControlFlow::Break;
            }
            shell.tick();
            glib::ControlFlow::Continue
        });
    }

    fn start_relay_from_user(self: &Rc<Self>) {
        if self.quitting.get() {
            return;
        }
        if self.relay.borrow().is_some() {
            self.window.present();
            return;
        }
        let Some(binary) = self.binary.clone() else {
            self.publish_failed(
                "highlite-relay was not found. Build it with `cargo build -p highlite-relay`, install the app with its bundled relay, or set HIGHLITE_RELAY_BIN."
                    .to_owned(),
            );
            return;
        };
        match RelayProcess::spawn(&self.paths, &binary, None) {
            Ok(process) => {
                self.ready_logged.set(false);
                let info = process.info().clone();
                *self.relay.borrow_mut() = Some(process);
                self.shared.publish(Snapshot {
                    phase: Phase::Starting,
                    port: Some(info.port),
                    relay_pid: Some(info.pid),
                    binary: Some(info.binary),
                    detail: "Waiting for the local relay health and token checks.".to_owned(),
                });
                self.apply_snapshot();
            }
            Err(error) => self.publish_failed(error),
        }
    }

    fn stop_relay(&self) {
        if let Some(mut process) = self.relay.borrow_mut().take() {
            process.stop();
        }
        self.ready_logged.set(false);
        self.shared.publish(Snapshot {
            phase: Phase::Stopped,
            port: None,
            relay_pid: None,
            binary: self.binary.clone(),
            detail: "Relay is stopped.".to_owned(),
        });
        self.apply_snapshot();
    }

    fn restart_relay(self: &Rc<Self>) {
        self.stop_relay();
        self.start_relay_from_user();
    }

    fn publish_failed(&self, detail: String) {
        self.shared.publish(Snapshot {
            phase: Phase::Failed,
            port: None,
            relay_pid: None,
            binary: self.binary.clone(),
            detail,
        });
        self.apply_snapshot();
    }

    fn tick(self: &Rc<Self>) {
        for action in self.shared.take_actions() {
            match action {
                Action::Show | Action::Present => self.window.present(),
                Action::Start => self.start_relay_from_user(),
                Action::Stop => self.stop_relay(),
                Action::Restart => self.restart_relay(),
                Action::Quit => {
                    self.request_quit();
                    return;
                }
            }
        }

        let poll = {
            let mut relay = self.relay.borrow_mut();
            relay.as_mut().map(RelayProcess::poll)
        };
        if let Some(poll) = poll {
            match poll {
                RelayPoll::Starting => {
                    if self.shared.snapshot().phase != Phase::Starting {
                        let info = self
                            .relay
                            .borrow()
                            .as_ref()
                            .map(|process| process.info().clone());
                        if let Some(info) = info {
                            self.shared.publish(Snapshot {
                                phase: Phase::Starting,
                                port: Some(info.port),
                                relay_pid: Some(info.pid),
                                binary: Some(info.binary),
                                detail: "Waiting for the local relay health and token checks."
                                    .to_owned(),
                            });
                        }
                    }
                }
                RelayPoll::Ready => {
                    let ready = self
                        .relay
                        .borrow()
                        .as_ref()
                        .map(|process| process.info().clone());
                    if let Some(info) = ready {
                        self.shared.publish(Snapshot {
                            phase: Phase::Running,
                            port: Some(info.port),
                            relay_pid: Some(info.pid),
                            binary: Some(info.binary),
                            detail: format!(
                                "Health and token checks passed. Captures are stored in {}.",
                                self.paths.data_dir.display()
                            ),
                        });
                        if !self.ready_logged.replace(true) {
                            eprintln!(
                                "highlite-desktop: relay ready at http://127.0.0.1:{}/ (token withheld)",
                                info.port
                            );
                        }
                    }
                }
                RelayPoll::Failed(detail) => {
                    self.ready_logged.set(false);
                    eprintln!("highlite-desktop: relay failed: {detail}");
                    if let Some(mut process) = self.relay.borrow_mut().take() {
                        process.stop();
                    }
                    self.publish_failed(detail);
                }
            }
        }

        let revision = self.shared.revision();
        if revision != self.last_ui_revision.get() {
            self.last_ui_revision.set(revision);
            self.apply_snapshot();
        }
        if revision != self.last_tray_revision.get() {
            self.last_tray_revision.set(revision);
            if let Some(handle) = self.tray.borrow().as_ref() {
                tray::publish(handle, &self.shared.snapshot());
            }
        }
        self.update_tray_note();
    }

    fn apply_snapshot(&self) {
        let snapshot = self.shared.snapshot();
        self.status_label.set_text(&snapshot.status_line());
        self.detail_label.set_text(&snapshot.compact_detail());
        match snapshot.phase {
            Phase::Running => {
                self.start_button.set_visible(false);
                self.stop_button.set_visible(true);
                self.stop_button.set_sensitive(true);
                self.restart_button.set_visible(true);
                self.restart_button.set_sensitive(true);
            }
            Phase::Starting => {
                self.start_button.set_label("Starting…");
                self.start_button.set_sensitive(false);
                self.start_button.set_visible(true);
                self.stop_button.set_visible(true);
                self.stop_button.set_sensitive(true);
                self.restart_button.set_visible(false);
            }
            Phase::Stopped | Phase::Failed => {
                self.start_button
                    .set_label(if snapshot.phase == Phase::Failed {
                        "Try Again"
                    } else {
                        "Start Relay"
                    });
                self.start_button.set_sensitive(true);
                self.start_button.set_visible(true);
                self.stop_button.set_visible(false);
                self.restart_button.set_visible(false);
            }
            Phase::Stopping => {
                self.start_button.set_label("Stopping…");
                self.start_button.set_sensitive(false);
                self.start_button.set_visible(true);
                self.stop_button.set_visible(false);
                self.restart_button.set_visible(false);
            }
        }
    }

    fn update_tray_note(&self) {
        let available = self.shared.tray_available();
        self.tray_note.set_visible(!available);
        if available {
            self.footer_label.set_text(&format!(
                "Captures stay on this device: {}",
                self.paths.data_dir.display()
            ));
        } else {
            self.footer_label.set_text(&format!(
                "Tray icon unavailable on this desktop. Captures stay on this device: {}",
                self.paths.data_dir.display()
            ));
        }
    }

    fn request_quit(&self) {
        if self.quitting.get() {
            return;
        }
        self.quitting.set(true);
        self.stop_relay();
        if let Some(handle) = self.tray.borrow_mut().take() {
            let _ = handle.shutdown();
        }
        self.application.quit();
    }
}

fn install_css() -> Result<(), String> {
    let provider = CssProvider::new();
    provider
        .load_from_data(CSS.as_bytes())
        .map_err(|error| format!("could not load Highlite styles: {error}"))?;
    if let Some(screen) = gdk::Screen::default() {
        gtk::StyleContext::add_provider_for_screen(
            &screen,
            &provider,
            gtk::STYLE_PROVIDER_PRIORITY_APPLICATION,
        );
    }
    Ok(())
}

fn main() -> glib::ExitCode {
    install_signal_handlers();
    let application_id = std::env::var("HIGHLITE_DESKTOP_APP_ID")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| APP_ID.to_owned());
    let application = Application::builder()
        .application_id(application_id)
        .build();
    let shell: Rc<RefCell<Option<Rc<Shell>>>> = Rc::new(RefCell::new(None));
    let shell_for_activate = Rc::clone(&shell);

    application.connect_activate(move |application| {
        if let Some(existing) = shell_for_activate.borrow().as_ref() {
            existing.open();
            return;
        }
        match Shell::new(application) {
            Ok(shell) => {
                let shell = Rc::new(shell);
                shell.wire();
                *shell_for_activate.borrow_mut() = Some(Rc::clone(&shell));
                shell.open();
                shell.start_relay_from_user();
                shell.install_timer();
            }
            Err(error) => {
                eprintln!("highlite-desktop: could not start: {error}");
                application.quit();
            }
        }
    });

    application.run()
}
