//! Flag evaluation against the Toggly `definitions/{app}/{env}` HTTP API
//! contract (mocked HTTP with realistic payloads).
//!
//! Exercises public client entry points — `is_enabled` / `is_disabled` /
//! `evaluate_gate` / `get_variant` / `get_variant_value` — after the provider
//! loads definitions over HTTP. Transport is mocked; evaluation is real.
//!
//! Complements `filter_parity_fixtures` / `variant_corpus` (which drive the
//! eval engine directly) and the live smoke tests against definitions.toggly.io.

use toggly::{EvalContext, Requirement, TogglyClient, TogglyConfig};
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const APP_KEY: &str = "contract-app";
const ENVIRONMENT: &str = "Production";

fn definitions_payload() -> serde_json::Value {
    serde_json::json!([
        {
            "featureKey": "FlagOn",
            "filters": [{"name": "AlwaysOn"}]
        },
        {
            "featureKey": "FlagOff",
            "filters": []
        },
        {
            "featureKey": "BetaOnly",
            "filters": [{
                "name": "Microsoft.Targeting",
                "parameters": {
                    "Audience.DefaultRolloutPercentage": 0,
                    "Audience.Groups:0": "beta"
                }
            }]
        },
        {
            "featureKey": "checkout-flow",
            "filters": [{"name": "AlwaysOn"}],
            "variants": [
                {"name": "A", "configurationValue": {"color": "blue"}},
                {"name": "B", "configurationValue": {"color": "green"}}
            ],
            "allocation": {
                "defaultWhenEnabled": "B",
                "user": [{"variant": "A", "users": ["alice"]}]
            }
        }
    ])
}

async fn client_against(server: &MockServer) -> TogglyClient {
    Mock::given(method("GET"))
        .and(path(format!("/definitions/{APP_KEY}/{ENVIRONMENT}")))
        .respond_with(ResponseTemplate::new(200).set_body_json(definitions_payload()))
        .expect(1)
        .mount(server)
        .await;

    TogglyClient::new(
        TogglyConfig::builder()
            .app_key(APP_KEY)
            .environment(ENVIRONMENT)
            .definitions_url(format!("{}/", server.uri()))
            .use_signed_definitions(false)
            .disable_background_refresh(true)
            .enable_live_updates(false)
            .enable_usage_tracking(false)
            .enable_metrics(false)
            .disable_entity_context_registration(true)
            .build(),
    )
    .await
    .expect("client loads definitions over HTTP")
}

#[tokio::test]
async fn definitions_payload_evaluates_through_public_client_apis() {
    let server = MockServer::start().await;
    let client = client_against(&server).await;
    let ctx = EvalContext::default();

    assert!(client
        .is_enabled("FlagOn", ctx.clone())
        .await
        .expect("FlagOn"));
    assert!(!client
        .is_enabled("FlagOff", ctx.clone())
        .await
        .expect("FlagOff"));
    assert!(client
        .is_disabled("FlagOff", ctx.clone())
        .await
        .expect("FlagOff disabled"));
    assert!(!client
        .is_enabled("Absent", ctx.clone())
        .await
        .expect("missing flag"));

    assert!(client
        .evaluate_gate(&["FlagOn", "FlagOff"], Requirement::Any, ctx.clone(), false)
        .await
        .expect("any gate"));
    assert!(!client
        .evaluate_gate(&["FlagOn", "FlagOff"], Requirement::All, ctx.clone(), false)
        .await
        .expect("all gate"));

    client.close().await;
}

#[tokio::test]
async fn targeting_filter_from_definitions_respects_groups() {
    let server = MockServer::start().await;
    let client = client_against(&server).await;

    let beta = EvalContext::builder()
        .identity("user-1")
        .groups(vec!["beta".into()])
        .build();
    let outsider = EvalContext::builder()
        .identity("user-2")
        .groups(vec!["other".into()])
        .build();

    assert!(client
        .is_enabled("BetaOnly", beta)
        .await
        .expect("beta member"));
    assert!(!client
        .is_enabled("BetaOnly", outsider)
        .await
        .expect("non-beta"));

    client.close().await;
}

#[tokio::test]
async fn variant_allocation_from_definitions_via_public_get_variant() {
    let server = MockServer::start().await;
    let client = client_against(&server).await;

    let alice = client
        .get_variant("checkout-flow", EvalContext::with_identity("alice"))
        .await
        .expect("alice variant");
    assert_eq!(alice.variant_name.as_deref(), Some("A"));
    assert_eq!(
        client
            .get_variant_value("checkout-flow", EvalContext::with_identity("alice"))
            .await
            .expect("alice value"),
        Some(serde_json::json!({"color": "blue"}))
    );

    let defaulted = client
        .get_variant("checkout-flow", EvalContext::default())
        .await
        .expect("default variant");
    assert_eq!(defaulted.variant_name.as_deref(), Some("B"));

    client.close().await;
}
