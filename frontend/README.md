# Getting Started with Create React App

This project was bootstrapped with [Create React App](https://github.com/facebook/create-react-app).

## Feature automation

Feature-specific automation is configured beside each feature in
`encounter_generator/data/rules/classes.py` or its subclass rule module using its
`automation` object.
The shared resolvers live in `src/components/FeatureAutomation.js`.

An automation object can define a toggle activation with an optional `usesDetail`
reference, plus effects such as `advantage`, `damage_bonus`, `resistance`, and
`armor_class`.
Effects can be gated by `activeOnly` or `requiresActiveFeatures`, which lists
stable rule IDs that must be active. Damage bonuses can reference a scaling
table with `valueDetail`, add bonus dice with `dice` or `diceDetail`, and declare
their attack requirements in `condition`. `diceUpgrade` can replace those dice
with a detail from another feature when that upgrade feature is present.
`diceCountFromDetail` can build dice notation from a scaling detail on another
feature, and `requiresActiveFeatures` gates the bonus on active features
identified by their stable rule IDs.
An `ability_score_tag` effect can display a tooltip-bearing tag beneath a matching
ability name; `{abilityScore}` in its tooltip is replaced with the character's
current score.
An `ability_score_bonus` effect can increase selected ability scores, optionally
limiting them with `maximum`; the sheet applies these as derived scores rather
than modifying the character's stored base scores.
`spell_grant` effects can add class-tagged spell instances with an optional
spellcasting `ability` and `ritualOnly` restriction.
Conditional effects can use `requiresFeatureChoice` with a stable `featureId`
and selected `value`. Resistance effects can specify `displayOrder`.
`combat_action` effects with `actionType`, `name`, and `description` add
conditional entries to the Combat Actions widget; `combat_tag` effects display
a conditional note beneath its action fields.
Advantage effects may include a `note` shown with the granting feature's name in
the saving-throw tooltip.
Toggle activations can set `ui: "combat_actions"` to show their activate/deactivate
control in the Combat Actions widget, with `activeMessage` displayed while active.
An `activationReminder` may reference another class feature by its stable rule ID
and provide an informational message shown when activating the feature.
Skill proficiency features can declare a `details.choice` with
`type: "skill_proficiency"` and `optionsSource: "class_skills"`; the
`skill_proficiency` effect can derive its granted skills from the saved feature
choice using `valueFrom: "feature_choice"`.
Extra Attack features can declare an `extra_attack` effect with the total number
of attacks made using the Attack action. The Combat Actions widget displays the
highest applicable count, so upgraded Extra Attack features replace earlier ones.
Movement features can declare a `speed_bonus` effect with a flat `value` and
optionally require that the character not be wearing a specified armor type.
Armor class effects can declare a base value, ability modifiers, and equipped
item-name fragments to ignore when checking armor requirements.
Features that permit a limited choice change after a rest can declare
`automation.restChoiceChange` with its rest type, count, and display description.
Add feature variations to the feature's `automation.effects` list. When a new
effect type is needed, add its shared resolver to `FeatureAutomation.js`.

## Available Scripts

In the project directory, you can run:

### `npm start`

Runs the app in the development mode.\
Open [http://localhost:3000](http://localhost:3000) to view it in your browser.

The page will reload when you make changes.\
You may also see any lint errors in the console.

### `npm test`

Launches the test runner in the interactive watch mode.\
See the section about [running tests](https://facebook.github.io/create-react-app/docs/running-tests) for more information.

### `npm run build`

Builds the app for production to the `build` folder.\
It correctly bundles React in production mode and optimizes the build for the best performance.

The build is minified and the filenames include the hashes.\
Your app is ready to be deployed!

See the section about [deployment](https://facebook.github.io/create-react-app/docs/deployment) for more information.

### `npm run eject`

**Note: this is a one-way operation. Once you `eject`, you can't go back!**

If you aren't satisfied with the build tool and configuration choices, you can `eject` at any time. This command will remove the single build dependency from your project.

Instead, it will copy all the configuration files and the transitive dependencies (webpack, Babel, ESLint, etc) right into your project so you have full control over them. All of the commands except `eject` will still work, but they will point to the copied scripts so you can tweak them. At this point you're on your own.

You don't have to ever use `eject`. The curated feature set is suitable for small and middle deployments, and you shouldn't feel obligated to use this feature. However we understand that this tool wouldn't be useful if you couldn't customize it when you are ready for it.

## Learn More

You can learn more in the [Create React App documentation](https://facebook.github.io/create-react-app/docs/getting-started).

To learn React, check out the [React documentation](https://reactjs.org/).

### Code Splitting

This section has moved here: [https://facebook.github.io/create-react-app/docs/code-splitting](https://facebook.github.io/create-react-app/docs/code-splitting)

### Analyzing the Bundle Size

This section has moved here: [https://facebook.github.io/create-react-app/docs/analyzing-the-bundle-size](https://facebook.github.io/create-react-app/docs/analyzing-the-bundle-size)

### Making a Progressive Web App

This section has moved here: [https://facebook.github.io/create-react-app/docs/making-a-progressive-web-app](https://facebook.github.io/create-react-app/docs/making-a-progressive-web-app)

### Advanced Configuration

This section has moved here: [https://facebook.github.io/create-react-app/docs/advanced-configuration](https://facebook.github.io/create-react-app/docs/advanced-configuration)

### Deployment

This section has moved here: [https://facebook.github.io/create-react-app/docs/deployment](https://facebook.github.io/create-react-app/docs/deployment)

### `npm run build` fails to minify

This section has moved here: [https://facebook.github.io/create-react-app/docs/troubleshooting#npm-run-build-fails-to-minify](https://facebook.github.io/create-react-app/docs/troubleshooting#npm-run-build-fails-to-minify)
