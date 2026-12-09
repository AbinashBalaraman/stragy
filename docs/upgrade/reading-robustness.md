# Reading a run's diagnostics

Open a completed backtest, choose **View details → Robustness & Monte Carlo**, then select a diagnostic. These panels describe a simulation, not live execution or a recommendation. Generated demo bars are not market observations.

- **Monte Carlo:** Reads the net-equity path, including fees and marked open positions. It samples daily equity returns independently with replacement, for the same number of return intervals as the input. The panel displays the actual number of paths and the seed. Every curve starts at initial capital. A 10th-percentile value is not the worst possible loss; the drawdown frequency is a fraction of simulated paths, not the probability of a future loss. The procedure does not preserve serial dependence. All-cash runs are unavailable rather than presented as predictive evidence.
- **Train/test holdout:** Uses the earlier 70% of bars for one independent simulation and the remainder for another. Both start in cash; a split does not carry positions forward. These runs assess a fixed rule set, not whether it was selected without hindsight. An unavailable ratio, such as profit factor with no losing trades, reads **N/A**, not zero. A short window produces an explanation, not an empty metrics table.
- **Sensitivity grid:** Each row uses the first named parameter; each column uses the second. Axis labels carry the original units (points, percent, ATR multiple, risk/reward multiple, or basis points). The current engine reports net return in percent for each cell. A legacy grid without a named metric is never assigned percentage units by guesswork. A failed cell displays N/A and the reason instead of a loss.

## References

- [SciPy bootstrap documentation](https://docs.scipy.org/doc/scipy/reference/generated/scipy.stats.bootstrap.html) explains with-replacement sampling. Stragy computes path percentiles, not SciPy confidence intervals.
- [Hyndman and Athanasopoulos, evaluating point forecast accuracy](https://otexts.com/fpp3/accuracy.html) distinguishes training and held-out test data. A historical split is not a guarantee.
- [Testing Library guiding principles](https://testing-library.com/docs/guiding-principles/) informs the tests that enter through the Results dashboard, select each panel, and verify its visible measurements.

Run the focused offline suite with `npm test -- src/test/unit/robustness-exposure.test.ts src/test/unit/metrics.test.ts src/test/components/robustness-diagnostics.test.tsx`.
