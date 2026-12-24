# frozen_string_literal: true

require "json"
require "pathname"

# Contract tests: shared filter-parity / variant-allocator fixtures are served
# as Toggly `definitions/{app}/{env}` JSON through WebMock, then evaluated via
# the public `Toggly::Client` APIs. HTTP transport is mocked; evaluation is real.
RSpec.describe "definitions API contract evaluation" do
  def app_key
    "contract-app"
  end

  def environment
    "Production"
  end

  def base_url
    "https://definitions.contract.test/"
  end

  def self.resolve_repo_path(*parts)
    cwd = Pathname.pwd.expand_path
    candidates = [
      cwd.join(*parts),
      cwd.join("..", *parts),
      cwd.join("..", "..", *parts),
      cwd.join("..", "..", "..", *parts)
    ]
    candidates.each do |candidate|
      return candidate.expand_path if candidate.exist?
    end

    walk = cwd
    6.times do
      candidate = walk.join(*parts)
      return candidate.expand_path if candidate.exist?
      break if walk.parent == walk

      walk = walk.parent
    end
    nil
  end

  def self.filter_parity_dir
    resolve_repo_path("docs", "filter-parity", "fixtures")
  end

  def self.variant_corpus_path
    resolve_repo_path("variant-allocator-corpus", "cases.json")
  end

  def self.load_filter_parity_fixtures
    directory = filter_parity_dir
    raise "docs/filter-parity/fixtures not found" if directory.nil?

    directory.glob("*.json").sort.map do |path|
      data = JSON.parse(path.read)
      [data.fetch("id"), data]
    end
  end

  def self.load_variant_corpus
    path = variant_corpus_path
    raise "variant-allocator-corpus/cases.json not found" if path.nil?

    JSON.parse(path.read)
  end

  def stub_definitions_payload(features)
    url = "#{base_url}definitions/#{app_key}/#{environment}"
    body = { "features" => features }.to_json
    stub_request(:get, url)
      .to_return(
        status: 200,
        body: body,
        headers: { "Content-Type" => "application/json", "ETag" => '"contract-1"' }
      )
  end

  def build_client
    Toggly::Client.new(
      app_key: app_key,
      environment: environment,
      base_url: base_url,
      use_signed_definitions: false,
      enable_live_updates: false,
      disable_background_refresh: true
    )
  end

  def context_from_filter_fixture(root)
    base = Toggly::Context.from_hash(root["context"] || {})
    headers = root["httpHeaders"]
    return Toggly::HttpRequestMapper.merge_into(headers, base) if headers.is_a?(Hash) && !headers.empty?

    base
  end

  def ruby_expectation(root)
    sdk = root.dig("sdkExpectations", "ruby")
    return [:boolean, root.fetch("expected") ? true : false] if sdk.nil?

    outcome = sdk["outcome"]
    return [:error, nil] if outcome == "error"
    return [:boolean, outcome] if [true, false].include?(outcome)

    [:boolean, root.fetch("expected") ? true : false]
  end

  it "finds the shared filter-parity and variant-allocator fixtures" do
    expect(self.class.filter_parity_dir).not_to be_nil
    expect(self.class.variant_corpus_path).not_to be_nil
    expect(self.class.load_filter_parity_fixtures).not_to be_empty
    expect(self.class.load_variant_corpus).not_to be_empty
  end

  it "loads a hand-authored definitions payload through Client#enabled?" do
    stub_definitions_payload(
      [
        { "featureKey" => "FlagOn", "filters" => [{ "name" => "AlwaysOn" }] },
        { "featureKey" => "FlagOff", "filters" => [{ "name" => "AlwaysOff" }] },
        {
          "featureKey" => "checkout-flow",
          "filters" => [{ "name" => "AlwaysOn" }],
          "variants" => [
            { "name" => "A", "configurationValue" => { "cta" => "Buy" }, "statusOverride" => "None" },
            { "name" => "B", "configurationValue" => { "cta" => "Purchase" }, "statusOverride" => "None" }
          ],
          "allocation" => {
            "defaultWhenEnabled" => "B",
            "user" => [{ "variant" => "A", "users" => ["alice"] }]
          }
        }
      ]
    )

    client = build_client
    begin
      expect(client.wait_for_ready(timeout: 5)).to be(true)
      expect(client.enabled?("FlagOn")).to be(true)
      expect(client.enabled?("FlagOff")).to be(false)
      expect(client.enabled?("Missing")).to be(false)

      variant = client.get_variant("checkout-flow", context: Toggly::Context.new(identity: "alice"))
      expect(variant).not_to be_nil
      expect(variant.name).to eq("A")
      expect(variant.configuration_value).to eq({ "cta" => "Buy" })
      expect(variant.reason).to eq("User")

      expect(WebMock).to have_requested(:get, "#{base_url}definitions/#{app_key}/#{environment}")
      expect(WebMock).not_to have_requested(:get, /evaluated-signed|evaluated-variants-signed/)
    ensure
      client.close
    end
  end

  load_filter_parity_fixtures.each do |fixture_id, root|
    it "evaluates filter-parity fixture #{fixture_id} via definitions HTTP + Client#enabled?" do
      feature = {
        "featureKey" => root.fetch("featureKey"),
        "requirementType" => root["requirementType"] || "Any",
        "filters" => Array(root["filters"]).map do |filter|
          {
            "name" => filter["name"],
            "parameters" => filter["parameters"] || {}
          }
        end
      }
      stub_definitions_payload([feature])

      kind, expected = ruby_expectation(root)
      client = build_client
      begin
        expect(client.wait_for_ready(timeout: 5)).to be(true)
        context = context_from_filter_fixture(root)

        if kind == :error
          expect { client.enabled?(root.fetch("featureKey"), context: context) }.to raise_error(StandardError)
        else
          actual = client.enabled?(root.fetch("featureKey"), context: context)
          expect(actual).to eq(expected), "fixture #{fixture_id} expected #{expected.inspect}, got #{actual.inspect}"
        end
      ensure
        client.close
      end
    end
  end

  load_variant_corpus.each do |kase|
    next if kase["ignoreCase"]

    it "evaluates variant corpus #{kase["id"]} via definitions HTTP + Client#get_variant" do
      feature = kase.fetch("feature")
      payload = {
        "featureKey" => feature.fetch("name"),
        "filters" => Array(feature["enabledFor"]),
        "variants" => feature["variants"],
        "allocation" => feature["allocation"]
      }
      stub_definitions_payload([payload])

      client = build_client
      begin
        expect(client.wait_for_ready(timeout: 5)).to be(true)
        context = Toggly::Context.new(
          identity: kase.dig("targeting", "userId"),
          groups: kase.dig("targeting", "groups") || []
        )
        expected = kase.fetch("expected")

        # `Client#enabled?` is intentionally filter-based only (statusOverride
        # does not flip it). Variant-enabled state — including statusOverride —
        # is exposed on `Client#get_variant`.
        variant = client.get_variant(feature.fetch("name"), context: context)
        if expected["variantName"].nil?
          expect(variant).to be_nil
        else
          expect(variant).not_to be_nil
          aggregate_failures("case #{kase["id"]}") do
            expect(variant.name).to eq(expected["variantName"])
            expect(variant.configuration_value).to eq(expected["configurationValue"])
            expect(variant.enabled).to eq(expected["enabled"])
            expect(variant.reason).to eq(expected["assignmentReason"])
          end
        end
      ensure
        client.close
      end
    end
  end
end
