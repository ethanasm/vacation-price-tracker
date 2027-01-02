import React from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { AirportField } from '@/components/aurora/airport-field';
import { Action, Head, Hint, TextLink, useSpoken } from '@/components/compare/parts';
import { placeFor } from '@/components/compare/place';
import { useFocusTargets } from '@/components/trip-detail/focus';
import { Save, Sheet } from '@/components/trip-detail/sheets';
import { T } from '@/components/trip-detail/text';
import { useBoardLayout } from '@/components/trip-detail/use-board-layout';
import { AIRLINE_NAMES } from '@/lib/airlines';
import { useAuth, type SignInProvider } from '@/lib/auth';
import { WEB_URL } from '@/lib/env';
import { Calendar, Check, ChevronRight, type LucideIcon, Pencil } from '@/lib/icons';
import { legalUrl } from '@/lib/legal';
import { type Ended, NOT_CARRIED, type PinpointsRoute, previewOf, stillWaiting, type Waiting } from '@/lib/pinpoints';
import { useTheme } from '@/lib/theme';
import { todayIso } from '@/lib/trip-form';
import { DarkCard, Kicker, Line, Lines, Page, PageTitle, useSideBySide } from './parts';
import { routeStore } from './route-store';
import { say } from './toast';
import { Provider } from './welcome';

const openUrl = (url: string): void => void Linking.openURL(url).catch(() => say('Couldn’t open the page'));

function Group({ icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }): React.JSX.Element {
  const c = useTheme().tokens.color;
  const { by } = useBoardLayout();
  return (
    <View style={styles.group}>
      <View style={[styles.head, { borderBottomColor: c.soft }]}>
        <Head icon={icon} size={by(18.6, 19.5, 21, 21)}>
          {title}
        </Head>
      </View>
      {children}
    </View>
  );
}

/** A Pinpoints route before it becomes a trip. Web twin: components/journeys/pinpoints-trip.tsx. */
export function PinpointsPreview({
  waiting,
  onCancel,
  onLater = () => routeStore.keep({ ...waiting, stage: 'later' }),
  children,
}: {
  waiting: Waiting;
  onCancel: () => void;
  onLater?: () => void;
  /** How to go on from here. */
  children: React.ReactNode;
}): React.JSX.Element {
  const { route } = waiting;
  const beside = useSideBySide();
  const { focus, returnTo } = useFocusTargets();
  const [changing, setChanging] = React.useState(false);
  const text = previewOf(route, todayIso(), placeFor, (code) => AIRLINE_NAMES[code] ?? code);
  const close = () => {
    setChanging(false);
    returnTo('origin');
  };
  return (
    <>
      <PageTitle right={<TextLink label="Cancel" testID="pinpoints-cancel" size={16} onPress={onCancel} />}>Your Pinpoints trip</PageTitle>
      <T size={16} weight={600} c="muted" style={styles.sub}>
        Review before you track
      </T>
      <View style={beside ? styles.across : null}>
        <View style={beside ? styles.aside : null}>
          <DarkCard testID="pinpoints-route">
            <Kicker>{text.kicker}</Kicker>
            <T size={25} weight={800} c="boardInk" line={1.2} tracking={-0.03} accessibilityRole="header" style={styles.route}>
              {text.title}
            </T>
            <T size={15.2} c="boardMuted">
              {text.places}
            </T>
            <Lines>
              <Line icon={Calendar} label="Suggested month" value={text.month ?? 'None'} />
            </Lines>
            {route.origin || route.dest ? (
              <TextLink
                ref={focus('origin')}
                c="boardSign"
                size={15.2}
                after={ChevronRight}
                label={route.origin ? 'Change origin' : 'Add where you leave from'}
                testID="pinpoints-origin"
                onPress={() => setChanging(true)}
              />
            ) : null}
          </DarkCard>
        </View>
        <View style={beside ? styles.rest : null}>
          {text.carried ? (
            <Group icon={Check} title="Carried over">
              <T size={16} line={1.45}>
                {text.carried}
              </T>
            </Group>
          ) : null}
          <Group icon={Pencil} title="Confirm in Tracker">
            <T size={16} line={1.45}>
              {text.confirm}
            </T>
            <Hint>{NOT_CARRIED}</Hint>
          </Group>
          <View style={styles.onward}>
            {children}
            <Hint>No prices are checked until you ask. This draft lasts 30 minutes.</Hint>
            <View style={styles.start}>
              <TextLink label="Finish later" testID="pinpoints-later" size={16} onPress={onLater} />
            </View>
          </View>
        </View>
      </View>
      <Sheet title="Where do you leave from?" open={changing} onClose={close}>
        {changing ? (
          <Origin
            route={route}
            onSave={(origin) => {
              routeStore.keep({ ...waiting, route: { ...route, origin } });
              close();
            }}
          />
        ) : null}
      </Sheet>
    </>
  );
}

function Origin({ route, onSave }: { route: PinpointsRoute; onSave: (origin: string) => void }): React.JSX.Element {
  const [origin, setOrigin] = React.useState(route.origin ?? '');
  const [problem, setProblem] = React.useState<string | null>(null);
  useSpoken(problem);
  const save = () => {
    const code = origin.trim().toUpperCase();
    if (!placeFor(code)) setProblem('Choose an airport from the list.');
    else if (code === route.dest) setProblem('That’s where you’re going. Choose another airport.');
    else onSave(code);
  };
  return (
    <View style={styles.origin}>
      {/* The list of airports opens over the button. */}
      <View style={styles.field}>
        <AirportField
          label="From"
          value={origin}
          onChangeText={(text) => {
            setOrigin(text);
            setProblem(null);
          }}
          placeholder="City or airport"
          testID="pinpoints-from"
          error={problem}
        />
      </View>
      <Save label="Save" testID="pinpoints-save-origin" onPress={save} />
    </View>
  );
}

/** A short page that a route can lead to: a heading, a line, and what to do next. */
function Short({ title, lead, children }: { title: string; lead: string; children: React.ReactNode }): React.JSX.Element {
  useSpoken(title);
  return (
    <View style={styles.short}>
      <PageTitle>{title}</PageTitle>
      <T size={17} c="muted" line={1.45} style={styles.lead}>
        {lead}
      </T>
      {children}
    </View>
  );
}

/** The link is no good any more. `onward` leaves it behind. */
export function PinpointsEnded({ ended, signedIn, onward }: { ended: Ended; signedIn: boolean; onward: () => void }): React.JSX.Element {
  return (
    <Short
      title="Start again from Pinpoints"
      lead="This link expired, was already used or belongs to another account. Your saved trips haven’t changed."
    >
      <Action label="Return to saved routes" testID="pinpoints-return" onPress={() => openUrl(ended.back)} />
      <Action
        quiet
        label={signedIn ? 'Continue to Tracker' : 'Start without a draft'}
        testID="pinpoints-onward"
        onPress={onward}
      />
    </Short>
  );
}

/** What someone who isn't signed in sees of the route that waits here. */
export function PinpointsWelcome({ waiting }: { waiting: Waiting }): React.JSX.Element {
  const { signIn, isSigningIn, error, appleAvailable } = useAuth();
  const [pressed, setPressed] = React.useState<SignInProvider | null>(null);
  useSpoken(error);
  const now = stillWaiting(waiting, null);
  const drop = () => routeStore.keep(null);
  const press = (provider: SignInProvider) => {
    setPressed(provider);
    // Reviewed here, so the form comes next once the account is known.
    routeStore.keep({ ...waiting, stage: 'accepted' });
    void signIn(provider);
  };
  let body: React.JSX.Element;
  if ('ended' in now) body = <PinpointsEnded ended={now} signedIn={false} onward={drop} />;
  else if (now.stage === 'later')
    body = (
      <Short title="Resume your trip" lead="Your Pinpoints draft is waiting. You can finish sign-in without starting a new trip.">
        <Action label="Resume draft" testID="pinpoints-resume" onPress={() => routeStore.keep({ ...waiting, stage: 'new' })} />
        <Action quiet label="Discard draft" testID="pinpoints-discard" onPress={drop} />
      </Short>
    );
  else
    body = (
      <PinpointsPreview waiting={waiting} onCancel={drop}>
        {error ? (
          <T size={15} weight={700} c="stop">
            {error}
          </T>
        ) : null}
        <View style={styles.providers}>
          <Provider name="google" busy={isSigningIn} waiting={pressed === 'google'} onPress={press} />
          {appleAvailable ? <Provider name="apple" busy={isSigningIn} waiting={pressed === 'apple'} onPress={press} /> : null}
        </View>
        <View style={styles.terms}>
          <Hint>By continuing, you accept our</Hint>
          <TextLink label="Terms" onPress={() => openUrl(legalUrl(WEB_URL, 'terms'))} />
          <TextLink label="Privacy" onPress={() => openUrl(legalUrl(WEB_URL, 'privacy'))} />
        </View>
      </PinpointsPreview>
    );
  return (
    <Page testID="pinpoints-welcome" locked>
      {body}
    </Page>
  );
}

const styles = StyleSheet.create({
  sub: { marginTop: 4, marginBottom: 16 },
  across: { flexDirection: 'row', alignItems: 'flex-start', gap: 48 },
  aside: { flex: 0.42 },
  rest: { flex: 0.58, marginTop: -20 },
  route: { marginTop: 6, marginBottom: 4 },
  group: { gap: 10, marginTop: 20 },
  head: { paddingBottom: 9, borderBottomWidth: 1 },
  onward: { gap: 10, marginTop: 20 },
  start: { alignItems: 'flex-start' },
  origin: { minHeight: 380, gap: 6 },
  field: { zIndex: 2 },
  short: { width: '100%', maxWidth: 530, gap: 10 },
  lead: { marginBottom: 10 },
  providers: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  terms: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10 },
});
