/* global $ */
$(function () {
  var reduceMotion = window.matchMedia(
    '(prefers-reduced-motion: reduce)'
  ).matches;

  // Navbar background after the hero.
  var $nav = $('.rncv-nav');
  function onScroll() {
    $nav.toggleClass('is-scrolled', window.scrollY > 24);
  }
  $(window).on('scroll', onScroll);
  onScroll();

  // Close the mobile menu after a link is chosen.
  $('#nav .nav-link').on('click', function () {
    $('#nav').collapse('hide');
  });

  // Theme toggle, remembered between visits.
  var $theme = $('#themeToggle');
  function paintTheme(theme) {
    $('html').attr('data-bs-theme', theme);
    $theme
      .find('i')
      .attr('class', theme === 'dark' ? 'bi bi-moon-stars' : 'bi bi-sun');
  }
  paintTheme($('html').attr('data-bs-theme'));
  $theme.on('click', function () {
    var next = $('html').attr('data-bs-theme') === 'dark' ? 'light' : 'dark';
    paintTheme(next);
    try {
      window.localStorage.setItem('rncv-theme', next);
    } catch (e) {
      // Storage can be blocked; the choice then lasts for this visit only.
    }
  });

  // Copy buttons.
  $('[data-copy]').on('click', function () {
    var $btn = $(this);
    var text = $btn.data('copy');
    var done = function () {
      $btn.find('i').attr('class', 'bi bi-check2 text-success');
      setTimeout(function () {
        $btn.find('i').attr('class', 'bi bi-clipboard');
      }, 1500);
    };
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).then(done);
    }
  });

  // Counters.
  function countUp($el) {
    var target = Number($el.data('count'));
    if (reduceMotion || target === 0) {
      $el.text(target);
      return;
    }
    $({ n: 0 }).animate(
      { n: target },
      {
        duration: 1200,
        step: function (now) {
          $el.text(Math.round(now));
        },
        complete: function () {
          $el.text(target);
        },
      }
    );
  }

  // Reveal on scroll.
  var $reveal = $('.reveal');
  if ('IntersectionObserver' in window && !reduceMotion) {
    var io = new window.IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var $el = $(entry.target);
          $el.addClass('is-in');
          $el.find('[data-count]').each(function () {
            countUp($(this));
          });
          io.unobserve(entry.target);
        });
      },
      { threshold: 0.15 }
    );
    $reveal.each(function () {
      io.observe(this);
    });
  } else {
    $reveal.addClass('is-in');
    $('[data-count]').each(function () {
      countUp($(this));
    });
  }

  // Subtle parallax on the hero backdrop.
  if (!reduceMotion) {
    var $hero = $('.hero');
    $(window).on('scroll', function () {
      if (window.scrollY < window.innerHeight) {
        $hero.css(
          'background-position',
          'center ' + window.scrollY * 0.25 + 'px'
        );
      }
    });
  }

  // Segment simulator: an illustration of the idea, not a measurement.
  function makeSimulator($row, count, onTick) {
    var timer = null;
    $row.empty();
    for (var n = 0; n < count; n++) {
      $row.append('<span class="seg"></span>');
    }
    var $segs = $row.children();
    return function run(mode) {
      clearInterval(timer);
      $segs.removeClass('is-origin is-cache');
      var i = 0;
      var origin = 0;
      var cache = 0;
      var cachedUpTo = Math.round(count * 0.75);
      timer = setInterval(
        function () {
          if (i >= count) {
            clearInterval(timer);
            return;
          }
          var fromCache = mode === 'second' && i < cachedUpTo;
          $segs.eq(i).addClass(fromCache ? 'is-cache' : 'is-origin');
          if (fromCache) cache++;
          else origin++;
          onTick(origin, cache, i + 1 === count);
          i++;
        },
        reduceMotion ? 20 : 220
      );
    };
  }

  var heroMode = 'first';
  var heroRun = makeSimulator(
    $('#heroSegs'),
    12,
    function (origin, cache, last) {
      if (!last) return;
      setTimeout(function () {
        heroMode = heroMode === 'first' ? 'second' : 'first';
        $('#heroLabel').text(
          heroMode === 'first'
            ? 'Launch 1 · from origin'
            : 'Launch 2 · from cache'
        );
        heroRun(heroMode);
      }, 1800);
    }
  );
  heroRun('first');

  var runSim = makeSimulator($('#simSegs'), 24, function (origin, cache) {
    $('#simOrigin').text(origin);
    $('#simCache').text(cache);
  });
  $('[data-sim]').on('click', function () {
    $('#simOrigin, #simCache').text(0);
    runSim($(this).data('sim'));
  });
});
