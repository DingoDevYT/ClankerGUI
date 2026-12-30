use std::path::Path;

use async_trait::async_trait;

use super::{
    Catalog, EventSink, Provider, ProviderInfo, ProviderStatus, TurnControl, TurnRequest,
    TurnSummary,
};
use crate::store::Settings;

/// Registry entry for a provider that has no adapter yet. Replace it with a real
/// `Provider` implementation in `ProviderRegistry::new` and the UI picks it up.
pub struct PlannedProvider {
    id: &'static str,
    name: &'static str,
}

impl PlannedProvider {
    pub fn new(id: &'static str, name: &'static str) -> Self {
        Self { id, name }
    }

    fn message(&self) -> String {
        format!("{} has no adapter yet.", self.name)
    }
}

#[async_trait]
impl Provider for PlannedProvider {
    fn info(&self) -> ProviderInfo {
        ProviderInfo {
            id: self.id,
            name: self.name,
            available: false,
            cloud: false,
            modes: vec![],
        }
    }

    async fn status(&self, _settings: &Settings) -> ProviderStatus {
        ProviderStatus {
            message: Some(self.message()),
            ..Default::default()
        }
    }

    async fn catalog(&self, _settings: &Settings, _cwd: &Path) -> Result<Catalog, String> {
        Ok(Catalog::default())
    }

    async fn run_turn(
        &self,
        _settings: &Settings,
        _request: TurnRequest,
        _events: EventSink,
        _control: TurnControl,
    ) -> Result<TurnSummary, String> {
        Err(self.message())
    }
}
