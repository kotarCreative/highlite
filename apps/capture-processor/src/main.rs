use std::error::Error;
use std::sync::Arc;

use capture_processor::artifacts::now_ms;
use capture_processor::{ArtifactStore, Config, ConvexClient, InstanceLock, Processor, router};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() {
    if let Err(error) = run().await {
        // Messages name configuration fields or a generic failure class; they
        // never include a token, source URL, title, transcript, or path.
        eprintln!("capture-processor: {error}");
        std::process::exit(1);
    }
}

async fn run() -> Result<(), Box<dyn Error>> {
    let config = Arc::new(Config::from_env()?);
    let _lock = InstanceLock::acquire(&config.artifact_dir)?;
    let store = ArtifactStore::open(config.artifact_dir.clone())?;
    let api = Arc::new(ConvexClient::new(&config)?);
    let processor = Arc::new(Processor::new(api, store.clone(), config.clone()));

    let reaper_store = store.clone();
    let reap_interval = config.reap_interval;
    let reaper = tokio::spawn(async move {
        let mut ticker = tokio::time::interval(reap_interval);
        loop {
            ticker.tick().await;
            let store = reaper_store.clone();
            let _ = tokio::task::spawn_blocking(move || store.reap(now_ms())).await;
        }
    });

    let listener = TcpListener::bind(config.bind).await?;
    eprintln!("capture processor listening on {}", config.bind);
    let app = router(store, config.artifact_token.clone());

    let poller = {
        let processor = processor.clone();
        tokio::spawn(async move { processor.run_forever().await })
    };

    tokio::select! {
        result = axum::serve(listener, app) => {
            reaper.abort();
            result?;
        }
        result = poller => {
            reaper.abort();
            match result {
                Ok(Ok(())) => return Err("processor stopped unexpectedly".into()),
                Ok(Err(error)) => return Err(Box::new(error)),
                Err(_) => return Err("processor task failed".into()),
            }
        }
    }
    Ok(())
}
