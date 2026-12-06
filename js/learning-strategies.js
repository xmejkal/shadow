/* Learning strategies (strategy pattern) for the self-learning settings search.
 *
 * Every strategy works on "genomes": arrays of numbers in [0, 1), one per tunable setting.
 * The runner in learning.js turns genomes into settings and scores them (higher is better).
 *
 * Interface:
 *   { id, label, description,
 *     create({ dimensionCount, populationSize, seeds, random }) -> { ask(), tell(genomes, scores) } }
 *   ask()  -> genomes to evaluate next (one "generation")
 *   tell() -> the scores for exactly those genomes, in the same order
 * Register new strategies in LEARNING_STRATEGIES at the bottom (e.g. CMA-ES, Bayesian optimisation).
 */
'use strict';

const GENOME_UPPER_LIMIT = 0.999999;
const clampGene = (value) => Math.min(GENOME_UPPER_LIMIT, Math.max(0, value));

/** Standard normal random number (Box-Muller). */
function gaussianRandom(random) {
  const first = Math.max(1e-12, random()), second = random();
  return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
}
const randomGenome = (dimensionCount, random) => Array.from({ length: dimensionCount }, () => random() * GENOME_UPPER_LIMIT);
/** Starting population: the seeds first, topped up with random genomes. */
function initialPopulation({ dimensionCount, populationSize, seeds, random }) {
  const population = seeds.slice(0, populationSize).map((seed) => seed.map(clampGene));
  while (population.length < populationSize) population.push(randomGenome(dimensionCount, random));
  return population;
}

/* ---------- Genetic algorithm ---------- */
const GA_ELITE_COUNT = 2;
const GA_TOURNAMENT_SIZE = 3;
const GA_GENE_MUTATION_PROBABILITY = 0.3;
const GA_MUTATION_SPREAD = 0.12;

const geneticAlgorithmStrategy = {
  id: 'genetic-algorithm',
  label: 'Genetic algorithm',
  description: 'A population of setups. The best survive, pairs are mixed (crossover) and small random changes (mutations) are added each generation.',
  create(options) {
    const { dimensionCount, populationSize, random } = options;
    let population = initialPopulation(options);
    const pickByTournament = (ranked) => {
      let winner = null;
      for (let round = 0; round < GA_TOURNAMENT_SIZE; round++) {
        const candidate = ranked[Math.floor(random() * ranked.length)];
        if (!winner || candidate.score > winner.score) winner = candidate;
      }
      return winner.genome;
    };
    return {
      ask: () => population,
      tell(genomes, scores) {
        const ranked = genomes.map((genome, index) => ({ genome, score: scores[index] })).sort((first, second) => second.score - first.score);
        const nextPopulation = ranked.slice(0, GA_ELITE_COUNT).map((entry) => entry.genome);
        while (nextPopulation.length < populationSize) {
          const parentA = pickByTournament(ranked), parentB = pickByTournament(ranked);
          const child = Array.from({ length: dimensionCount }, (_, gene) => {
            const inherited = random() < 0.5 ? parentA[gene] : parentB[gene];
            return random() < GA_GENE_MUTATION_PROBABILITY ? clampGene(inherited + gaussianRandom(random) * GA_MUTATION_SPREAD) : inherited;
          });
          nextPopulation.push(child);
        }
        population = nextPopulation;
      },
    };
  },
};

/* ---------- (1 + lambda) evolution strategy with the one-fifth success rule ---------- */
const ES_INITIAL_STEP = 0.15;
const ES_STEP_GROWTH = 1.5;
const ES_STEP_SHRINK = 0.82;
const ES_MIN_STEP = 0.01;
const ES_MAX_STEP = 0.5;

const evolutionStrategy = {
  id: 'evolution-strategy',
  label: 'Evolution strategy (1+λ)',
  description: 'Keeps one best setup and tries mutated copies of it. Takes bigger steps while it keeps improving, smaller ones when it stalls.',
  create(options) {
    const { dimensionCount, populationSize, random } = options;
    let parent = null, parentScore = -Infinity, step = ES_INITIAL_STEP, isFirstGeneration = true;
    let pending = initialPopulation(options); // first generation: seeds + random, to pick a good parent
    return {
      ask: () => pending,
      tell(genomes, scores) {
        let bestIndex = 0;
        scores.forEach((score, index) => { if (score > scores[bestIndex]) bestIndex = index; });
        const improved = scores[bestIndex] > parentScore;
        if (improved) { parent = genomes[bestIndex]; parentScore = scores[bestIndex]; }
        if (!isFirstGeneration) step = Math.min(ES_MAX_STEP, Math.max(ES_MIN_STEP, step * (improved ? ES_STEP_GROWTH : ES_STEP_SHRINK)));
        isFirstGeneration = false;
        pending = Array.from({ length: populationSize }, () => Array.from({ length: dimensionCount }, (_, gene) => clampGene(parent[gene] + gaussianRandom(random) * step)));
      },
    };
  },
};

/* ---------- Random search (baseline) ---------- */
const randomSearchStrategy = {
  id: 'random-search',
  label: 'Random search (baseline)',
  description: 'Tries completely random setups. Useful to see whether the smarter strategies actually learn something.',
  create(options) {
    let pending = initialPopulation(options);
    return {
      ask: () => pending,
      tell() { pending = Array.from({ length: options.populationSize }, () => randomGenome(options.dimensionCount, options.random)); },
    };
  },
};

const LEARNING_STRATEGIES = [geneticAlgorithmStrategy, evolutionStrategy, randomSearchStrategy];
