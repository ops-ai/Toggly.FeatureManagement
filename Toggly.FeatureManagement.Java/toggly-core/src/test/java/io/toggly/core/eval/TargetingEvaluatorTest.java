package io.toggly.core.eval;

import io.toggly.core.context.EvaluationContext;
import io.toggly.core.model.FeatureFilter;
import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;

class TargetingEvaluatorTest {

    private final TargetingEvaluator evaluator = TargetingEvaluator.INSTANCE;

    @Test
    void indexedUsersRequireExplicitIgnoreCase() {
        EvaluationContext context = EvaluationContext.builder().identity("alice").build();
        Map<String, Object> params = new HashMap<>();
        params.put("Audience.Users:0", "Alice");
        assertFalse(evaluator.evaluate(FeatureFilter.of("Targeting", params), "flag", context));
        params.put("IgnoreCase", "invalid");
        assertFalse(evaluator.evaluate(FeatureFilter.of("Targeting", params), "flag", context));
        params.put("IgnoreCase", "True");
        assertTrue(evaluator.evaluate(FeatureFilter.of("Targeting", params), "flag", context));
    }

    @Test
    void shouldMatchTargetedUser() {
        Map<String, Object> params = new HashMap<>();
        params.put("users", "user-123,user-456");

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext context = EvaluationContext.builder()
                .identity("user-123")
                .build();

        assertTrue(evaluator.evaluate(filter, "test-feature", context));
    }

    @Test
    void shouldNotMatchNonTargetedUser() {
        Map<String, Object> params = new HashMap<>();
        params.put("users", "user-123,user-456");

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext context = EvaluationContext.builder()
                .identity("user-789")
                .build();

        assertFalse(evaluator.evaluate(filter, "test-feature", context));
    }

    @Test
    void shouldMatchTargetedGroup() {
        Map<String, Object> params = new HashMap<>();
        params.put("groups", "beta-testers,premium");

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext context = EvaluationContext.builder()
                .identity("user-123")
                .addGroup("beta-testers")
                .build();

        assertTrue(evaluator.evaluate(filter, "test-feature", context));
    }

    @Test
    void shouldNotMatchNonTargetedGroup() {
        Map<String, Object> params = new HashMap<>();
        params.put("groups", "beta-testers,premium");

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext context = EvaluationContext.builder()
                .identity("user-123")
                .addGroup("standard")
                .build();

        assertFalse(evaluator.evaluate(filter, "test-feature", context));
    }

    @Test
    void shouldSupportAudienceIndexedFormat() {
        Map<String, Object> params = new HashMap<>();
        params.put("Audience.Users:0", "admin@example.com");
        params.put("Audience.Users:1", "user@example.com");
        params.put("Audience.Groups:0", "admins");

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext userContext = EvaluationContext.builder()
                .identity("admin@example.com")
                .build();

        EvaluationContext groupContext = EvaluationContext.builder()
                .identity("some-user")
                .addGroup("admins")
                .build();

        assertTrue(evaluator.evaluate(filter, "test", userContext));
        assertTrue(evaluator.evaluate(filter, "test", groupContext));
    }

    @Test
    void shouldApplyDefaultRolloutPercentage() {
        Map<String, Object> params = new HashMap<>();
        params.put("DefaultRolloutPercentage", 100);

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext context = EvaluationContext.builder()
                .identity("user-123")
                .build();

        assertTrue(evaluator.evaluate(filter, "test-feature", context));
    }

    @Test
    void shouldEnableAnonymousWhenDefaultRolloutIs100() {
        Map<String, Object> params = new HashMap<>();
        params.put("Audience.DefaultRolloutPercentage", 100);

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        assertTrue(evaluator.evaluate(filter, "test-feature", EvaluationContext.empty()));
    }

    @Test
    void shouldDisableAnonymousWhenDefaultRolloutIs0() {
        Map<String, Object> params = new HashMap<>();
        params.put("Audience.DefaultRolloutPercentage", 0);

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        assertFalse(evaluator.evaluate(filter, "test-feature", EvaluationContext.empty()));
    }

    @Test
    void shouldFailClosedAnonymousWhenDefaultRolloutIsPartial() {
        Map<String, Object> params = new HashMap<>();
        params.put("Audience.DefaultRolloutPercentage", 50);

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        assertFalse(evaluator.evaluate(filter, "test-feature", EvaluationContext.empty()));
    }

    @Test
    void shouldTreatBlankIdentityAsAnonymousForPartialRollout() {
        Map<String, Object> params = new HashMap<>();
        params.put("Audience.DefaultRolloutPercentage", 50);

        FeatureFilter filter = FeatureFilter.of("Targeting", params);
        EvaluationContext blankIdentity = EvaluationContext.builder().identity("").build();

        assertFalse(evaluator.evaluate(filter, "test-feature", blankIdentity));
    }

    @Test
    void shouldUseStickyBucketForPartialDefaultRolloutWithIdentity() {
        String featureKey = "targeting-rollout";
        String identity = "sticky-user";
        double bucket = PercentageEvaluator.INSTANCE.calculateBucket(identity, featureKey);

        Map<String, Object> above = new HashMap<>();
        above.put("Audience.DefaultRolloutPercentage", bucket + 0.01);
        assertTrue(evaluator.evaluate(FeatureFilter.of("Targeting", above), featureKey,
                EvaluationContext.builder().identity(identity).build()));

        Map<String, Object> below = new HashMap<>();
        below.put("Audience.DefaultRolloutPercentage", bucket - 0.01);
        assertFalse(evaluator.evaluate(FeatureFilter.of("Targeting", below), featureKey,
                EvaluationContext.builder().identity(identity).build()));
    }

    @Test
    void shouldPreferUserMatchOverPercentage() {
        Map<String, Object> params = new HashMap<>();
        params.put("users", "special-user");
        params.put("DefaultRolloutPercentage", 0);

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext context = EvaluationContext.builder()
                .identity("special-user")
                .build();

        // User match should win even with 0% rollout
        assertTrue(evaluator.evaluate(filter, "test-feature", context));
    }

    @Test
    void shouldHandleMultipleGroups() {
        Map<String, Object> params = new HashMap<>();
        params.put("groups", "group-a");

        FeatureFilter filter = FeatureFilter.of("Targeting", params);

        EvaluationContext context = EvaluationContext.builder()
                .identity("user-123")
                .groups(Set.of("group-b", "group-a", "group-c"))
                .build();

        assertTrue(evaluator.evaluate(filter, "test-feature", context));
    }

    @Test
    void stringIdentityTypeRejectsNumericIdAndNullGroupSlotDoesNotThrow() {
        Map<String, Object> named = new HashMap<>();
        named.put("Audience.Users:0", "alice");
        named.put("Audience.DefaultRolloutPercentage", 0);
        FeatureFilter users = FeatureFilter.of("Targeting", named);

        assertFalse(evaluator.evaluate(users, "flag", EvaluationContext.empty()));
        assertFalse(evaluator.evaluate(
                users, "flag", EvaluationContext.builder().identity(null).build()));
        assertFalse(evaluator.evaluate(
                users, "flag", EvaluationContext.builder().identity("").build()));

        Map<String, Object> groups = new HashMap<>();
        groups.put("Audience.Groups:0", "beta");
        groups.put("Audience.DefaultRolloutPercentage", 0);
        FeatureFilter groupFilter = FeatureFilter.of("Targeting", groups);

        Set<String> besideNull = new HashSet<>();
        besideNull.add(null);
        besideNull.add("beta");
        assertTrue(evaluator.evaluate(
                groupFilter,
                "flag",
                EvaluationContext.builder().groups(besideNull).build()));

        Set<String> onlyNull = new HashSet<>();
        onlyNull.add(null);
        assertFalse(evaluator.evaluate(
                groupFilter,
                "flag",
                EvaluationContext.builder().groups(onlyNull).build()));

        Map<String, Object> rollout = new HashMap<>();
        rollout.put("Audience.Groups:0", "beta");
        rollout.put("Audience.DefaultRolloutPercentage", 100);
        assertTrue(evaluator.evaluate(
                FeatureFilter.of("Targeting", rollout),
                "flag",
                EvaluationContext.builder().groups(onlyNull).build()));
    }
}
